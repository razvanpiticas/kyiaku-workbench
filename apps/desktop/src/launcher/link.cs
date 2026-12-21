using System;
using System.IO;
using System.IO.Pipes;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

/// <summary>
/// The program an agent starts as one of its tool servers, on Windows. It does what the packaged program does with
/// --session (session-relay.ts), in about a sixth of its memory: it proves to the window that it belongs to the running
/// session, makes the window prove the same, and then only passes bytes on. It ends with the agent or with the session.
/// Built for 32 bits, and reading its few messages without a JSON library, it takes half of what it would otherwise. It has no
/// console of its own, as the packaged program has none, so Windows starts no console host beside it and Ctrl+C in the
/// agent's terminal never reaches it. It ends when the agent closes its input.
/// </summary>
static class Link
{
    const string Switch = "--session";
    const string FileVariable = "WORKBENCH_SESSION_FILE";
    const int Protocol = 1;
    /// <summary>What both sides prove to each other (ATTACH in session-gate.ts).</summary>
    const string Attach = "attach to the session";
    /// <summary>How long either side waits for the other (ANSWER_TIMEOUT_MS in the helper's conversation).</summary>
    const int AnswerMs = 5000;
    /// <summary>An agent that starts itself again may be faster than the window, which puts the file back (secret-file.ts).</summary>
    const int SecretWaitMs = 10000;
    const int SecretPollMs = 50;
    const int MaxMessage = 4096;
    const string Ended = "The Workbench session of this agent has ended";
    const string NotOurs = "This program belongs to an agent that Workbench started";

    static int Main(string[] args)
    {
        // Windows would show its crash dialog to the member. Nothing that goes wrong here is worth one.
        AppDomain.CurrentDomain.UnhandledException += (sender, crash) => Environment.Exit(Fail(Ended));
        int at = Array.IndexOf(args, Switch);
        string address = at >= 0 && at + 1 < args.Length ? args[at + 1] : null;
        string variable = at >= 0 && at + 2 < args.Length ? args[at + 2] : null;
        byte[] secret;
        try
        {
            secret = OwnSecret(variable);
        }
        catch (Exception error)
        {
            if (!(error is IOException || error is UnauthorizedAccessException || error is TimeoutException)) throw;
            return Fail(Ended);
        }
        if (address == null || secret == null) return Fail(NotOurs);
        NamedPipeClientStream pipe;
        try
        {
            pipe = Introduce(address, secret);
        }
        catch (Exception error)
        {
            if (error is OutOfMemoryException) throw;
            return Fail(Ended);
        }
        Pass(pipe);
        return 0;
    }

    static int Fail(string reason)
    {
        Console.Error.WriteLine(reason);
        return 1;
    }

    /// <summary>The secret stands in a file that the agent's settings name, or in the variable of this link. Null when it isn't one.</summary>
    static byte[] OwnSecret(string variable)
    {
        string file = Environment.GetEnvironmentVariable(FileVariable);
        string text = file != null ? AwaitSecret(file) : variable == null ? null : Environment.GetEnvironmentVariable(variable);
        return Hex(text);
    }

    /// <summary>Waits for the secret. It gives up at once when the session is over, because its whole folder is gone then.</summary>
    static string AwaitSecret(string file)
    {
        DateTime until = DateTime.UtcNow.AddMilliseconds(SecretWaitMs);
        string folder = Path.GetDirectoryName(file);
        for (;;)
        {
            try
            {
                // Like Node, it lets the window take the file away while this reads it.
                using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                using (var reader = new StreamReader(stream, new UTF8Encoding(false)))
                {
                    return reader.ReadToEnd();
                }
            }
            catch (Exception error)
            {
                if (!(error is IOException || error is UnauthorizedAccessException)) throw;
                if (DateTime.UtcNow > until || !Directory.Exists(folder)) throw;
            }
            Thread.Sleep(SecretPollMs);
        }
    }

    /// <summary>Connects, and proves on both sides that each holds the secret, within the time either side waits.</summary>
    static NamedPipeClientStream Introduce(string address, byte[] secret)
    {
        // Windows lets one synchronous handle read or write, never both at once, and nothing can end a waiting read on it.
        var pipe = new NamedPipeClientStream(".", PipeName(address), PipeDirection.InOut, PipeOptions.Asynchronous);
        var guard = new object();
        bool introduced = false;
        // A read that waits has no time limit of its own.
        using (new Timer(state => { lock (guard) if (!introduced) pipe.Dispose(); }, null, AnswerMs, Timeout.Infinite))
        {
            try
            {
                pipe.Connect(AnswerMs);
                string nonce = Nonce();
                Send(pipe, "{\"protocol\":" + Protocol + ",\"nonce\":\"" + nonce + "\"}");
                // The window writes exactly this, and anything else is not the window (sessionChallengeSchema).
                Match challenge = Regex.Match(Receive(pipe), "^\\{\"nonce\":\"([0-9a-f]{64})\",\"proof\":\"([0-9a-f]{64})\"\\}\\z");
                if (!challenge.Success) throw new InvalidDataException("Not a challenge");
                string desktop = challenge.Groups[1].Value;
                string proof = challenge.Groups[2].Value;
                // Nothing from the agent may reach a program that only pretends to be the window.
                if (!Same(Hex(proof), Prove(secret, "desktop", desktop, nonce))) throw new InvalidDataException("Nobody trustworthy answered");
                Send(pipe, "{\"proof\":\"" + ToHex(Prove(secret, "session", desktop, nonce)) + "\"}");
                lock (guard)
                {
                    if (!pipe.IsConnected) throw new TimeoutException("Too late");
                    introduced = true;
                }
                return pipe;
            }
            catch
            {
                pipe.Dispose();
                throw;
            }
        }
    }

    /// <summary>A pipe of this computer, written with either slash: Codex's settings turn every backslash around.</summary>
    static string PipeName(string address)
    {
        Match local = Regex.Match(address, @"^[\\/]{2}\.[\\/]pipe[\\/]([^\\/]+)$", RegexOptions.IgnoreCase);
        if (!local.Success) throw new ArgumentException("Not a pipe of this computer");
        return local.Groups[1].Value;
    }

        /// <summary>The agent's input goes to the window, and the window's answers to the agent, until either ends.</summary>
    static void Pass(Stream pipe)
    {
        Stream input = Console.OpenStandardInput();
        Stream output = Console.OpenStandardOutput();
        // Closing the input is how an agent ends its server. A pipe has no half that stays open.
        var toWindow = new Thread(() => Copy(input, pipe)) { IsBackground = true };
        toWindow.Start();
        Copy(pipe, output);
        Environment.Exit(0);
    }

    static void Copy(Stream from, Stream to)
    {
        var buffer = new byte[65536];
        try
        {
            for (int read; (read = from.Read(buffer, 0, buffer.Length)) > 0;)
            {
                to.Write(buffer, 0, read);
                to.Flush();
            }
        }
        catch (Exception error)
        {
            if (!(error is IOException || error is ObjectDisposedException || error is InvalidOperationException)) throw;
        }
        Environment.Exit(0);
    }

    /// <summary>As prove() in the helper's conversation: HMAC-SHA256 with the secret over JSON.stringify([side, desktop, other, content]).</summary>
    static byte[] Prove(byte[] secret, string side, string desktop, string other)
    {
        // Every part is plain hexadecimal or ASCII without quotes, so JSON.stringify writes exactly this.
        string content = "[\"" + side + "\",\"" + desktop + "\",\"" + other + "\",\"" + Attach + "\"]";
        using (var hmac = new HMACSHA256(secret))
        {
            return hmac.ComputeHash(Encoding.UTF8.GetBytes(content));
        }
    }

    static string Nonce()
    {
        var bytes = new byte[32];
        using (var random = new RNGCryptoServiceProvider()) random.GetBytes(bytes);
        return ToHex(bytes);
    }

    static void Send(Stream pipe, string message)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(message + "\n");
        pipe.Write(bytes, 0, bytes.Length);
        pipe.Flush();
    }

    /// <summary>One line, read byte by byte, so nothing after it is taken from whoever reads next.</summary>
    static string Receive(Stream pipe)
    {
        var bytes = new MemoryStream();
        for (;;)
        {
            int next = pipe.ReadByte();
            if (next < 0) throw new EndOfStreamException("The conversation ended early");
            if (next == '\n') return Encoding.UTF8.GetString(bytes.ToArray());
            if (bytes.Length >= MaxMessage) throw new InvalidDataException("The message is too long");
            bytes.WriteByte((byte)next);
        }
    }

    /// <summary>Null unless it is a whole number of bytes in hexadecimal.</summary>
    static byte[] Hex(string text)
    {
        if (string.IsNullOrEmpty(text) || text.Length % 2 != 0) return null;
        var bytes = new byte[text.Length / 2];
        for (int i = 0; i < bytes.Length; i++)
        {
            int high = Digit(text[2 * i]), low = Digit(text[2 * i + 1]);
            if (high < 0 || low < 0) return null;
            bytes[i] = (byte)(high * 16 + low);
        }
        return bytes;
    }

    static int Digit(char c)
    {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        if (c >= 'A' && c <= 'F') return c - 'A' + 10;
        return -1;
    }

    static string ToHex(byte[] bytes)
    {
        var text = new StringBuilder(bytes.Length * 2);
        foreach (byte b in bytes) text.Append(b.ToString("x2"));
        return text.ToString();
    }

    /// <summary>Takes as long whichever byte differs.</summary>
    static bool Same(byte[] a, byte[] b)
    {
        if (a == null || b == null || a.Length != b.Length) return false;
        int difference = 0;
        for (int i = 0; i < a.Length; i++) difference |= a[i] ^ b[i];
        return difference == 0;
    }
}

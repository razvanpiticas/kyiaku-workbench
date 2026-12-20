using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

/// <summary>
/// Workbench's own claude and codex on Windows, in the tabs of its console only. It asks the window how to start the real
/// one, starts it in the same console and waits for it. Without an answer the real one starts as in any other terminal.
/// Electron can't do that, because a program with windows has no console.
/// </summary>
static class Launcher
{
    const int ConnectMs = 2000;
    const int NotFound = 9009;
    static volatile bool started;

    static int Main(string[] args)
    {
        // Ctrl+C belongs to the agent. Before that it ends the question.
        Console.CancelKeyPress += (sender, press) => press.Cancel = started;
        string own = Assembly.GetExecutingAssembly().Location;
        string command = Path.GetFileNameWithoutExtension(own).ToLowerInvariant();
        string line = TypedLine();
        string tab = Environment.GetEnvironmentVariable("WORKBENCH_TAB");
        if (!string.IsNullOrEmpty(tab))
        {
            try
            {
                return Follow(Ask(tab, command, args, line), command);
            }
            catch (Exception error)
            {
                if (!(error is IOException || error is TimeoutException || error is UnauthorizedAccessException || error is ArgumentException)) throw;
                Console.Error.WriteLine("Workbench couldn't connect this agent. It runs without Workbench's tools.");
            }
        }
        string real = Find(command, Path.GetDirectoryName(own));
        if (real == null) return Missing(command);
        bool script = !real.EndsWith(".exe", StringComparison.OrdinalIgnoreCase);
        return script
            ? Run(Environment.GetEnvironmentVariable("ComSpec") ?? "cmd.exe", "/d /v:off /s /c \"\"" + real + "\" " + line + "\"")
            : Run(real, line);
    }

    static IDictionary<string, object> Ask(string tab, string command, string[] args, string line)
    {
        var variables = new Dictionary<string, string>();
        foreach (DictionaryEntry variable in Environment.GetEnvironmentVariables()) variables[(string)variable.Key] = (string)variable.Value;
        var json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        string question = json.Serialize(new Dictionary<string, object> {
            { "agent", command == "claude" ? "claude-code" : command }, { "pid", Process.GetCurrentProcess().Id },
            { "folder", Environment.CurrentDirectory }, { "args", args }, { "line", line }, { "env", variables },
        });
        using (var pipe = new NamedPipeClientStream(".", tab.Substring(tab.LastIndexOf('\\') + 1), PipeDirection.InOut))
        {
            pipe.Connect(ConnectMs);
            byte[] bytes = new UTF8Encoding(false).GetBytes(question + "\n");
            pipe.Write(bytes, 0, bytes.Length);
            pipe.Flush();
            string answer = new StreamReader(pipe, Encoding.UTF8).ReadLine();
            if (answer == null) throw new IOException("No answer");
            return (IDictionary<string, object>)json.DeserializeObject(answer);
        }
    }

    static int Follow(IDictionary<string, object> start, string command)
    {
        if (!start.ContainsKey("file")) return Missing(command);
        foreach (var variable in (IDictionary<string, object>)start["env"]) Environment.SetEnvironmentVariable(variable.Key, (string)variable.Value);
        if (start.ContainsKey("notice")) Console.Error.WriteLine((string)start["notice"]);
        return Run((string)start["file"], (string)start["args"]);
    }

    /// <summary>The agent gets this console, this environment and whatever the input and output are connected to.</summary>
    static int Run(string file, string line)
    {
        started = true;
        using (var agent = Process.Start(new ProcessStartInfo(file, line) { UseShellExecute = false }))
        {
            agent.WaitForExit();
            return agent.ExitCode;
        }
    }

    static int Missing(string command)
    {
        Console.Error.WriteLine(command + " isn't installed on this computer.");
        return NotFound;
    }

    /// <summary>What was typed behind the command, exactly as Windows handed it over.</summary>
    static string TypedLine()
    {
        return Regex.Replace(Environment.CommandLine, "^\\s*(\"[^\"]*\"|[^\\s\"]+)+\\s*", "");
    }

    static string Find(string command, string own)
    {
        foreach (string folder in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
        {
            if (folder.Length == 0 || string.Equals(folder.TrimEnd('\\'), own, StringComparison.OrdinalIgnoreCase)) continue;
            foreach (string suffix in (Environment.GetEnvironmentVariable("PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").Split(';'))
            {
                string file;
                try { file = Path.Combine(folder, command + suffix.ToLowerInvariant()); }
                catch (ArgumentException) { continue; }
                if (suffix.Length > 0 && File.Exists(file)) return file;
            }
        }
        return null;
    }
}

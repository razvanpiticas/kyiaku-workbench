# A plain Windows dialog outside of the screen that the member left for another window while its button had the focus.
# Windows then loses the message that clicks this button. Pressing "Go on" makes the dialog say "Done".
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
public static class InactiveDialog {
  delegate IntPtr Procedure(IntPtr dialog, uint message, IntPtr first, IntPtr second);
  [StructLayout(LayoutKind.Sequential)] struct Message { public IntPtr Window; public uint Id; public IntPtr First, Second; public uint Time; public int X, Y; }
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr CreateDialogIndirectParamW(IntPtr module, byte[] template, IntPtr parent, Procedure procedure, IntPtr parameter);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool SetDlgItemTextW(IntPtr dialog, int control, string text);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr dialog, int control);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int how);
  [DllImport("user32.dll")] static extern IntPtr SetFocus(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr SetActiveWindow(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern int GetMessageW(out Message message, IntPtr window, uint first, uint last);
  [DllImport("user32.dll")] static extern bool IsDialogMessageW(IntPtr dialog, ref Message message);
  const uint Command = 0x0111, Caption = 0x00C00000, Visible = 0x10000000, Child = 0x40000000, TabStop = 0x00010000;
  const ushort Button = 0x0080, Label = 0x0082, GoOn = 1, Said = 2;
  const int ShowWithoutActivating = 4;
  static readonly Procedure Answer = (dialog, message, first, second) => {
    if (message != Command || first.ToInt64() != GoOn) return IntPtr.Zero;
    SetDlgItemTextW(dialog, Said, "Done");
    return new IntPtr(1);
  };
  static void Text(BinaryWriter to, string text) { to.Write(Encoding.Unicode.GetBytes(text + "\0")); }
  static void Control(BinaryWriter to, ushort kind, uint style, short top, ushort id, string text) {
    while (to.BaseStream.Length % 4 != 0) to.Write((byte)0);
    to.Write(Child | Visible | style); to.Write(0u);
    to.Write((short)10); to.Write(top); to.Write((short)80); to.Write((short)14); to.Write(id);
    to.Write((ushort)0xFFFF); to.Write(kind); Text(to, text); to.Write((ushort)0);
  }
  static IntPtr Show(string title) {
    var template = new MemoryStream();
    var to = new BinaryWriter(template);
    to.Write(Caption); to.Write(0u); to.Write((ushort)2);
    to.Write((short)-15000); to.Write((short)-15000); to.Write((short)120); to.Write((short)70);
    to.Write((ushort)0); to.Write((ushort)0); Text(to, title);
    Control(to, Button, TabStop, 5, GoOn, "Go on");
    Control(to, Label, 0, 25, Said, "Waiting");
    var dialog = CreateDialogIndirectParamW(IntPtr.Zero, template.ToArray(), IntPtr.Zero, Answer, IntPtr.Zero);
    if (dialog == IntPtr.Zero) throw new Win32Exception();
    ShowWindow(dialog, ShowWithoutActivating);
    return dialog;
  }
  public static void Run(string title) {
    var dialog = Show(title);
    var other = Show("Another window");
    var before = GetForegroundWindow();
    SetFocus(GetDlgItem(dialog, GoOn));
    SetActiveWindow(other);
    // Windows may have let these two take the keyboard from whoever works on this computer.
    if (GetForegroundWindow() != before) SetForegroundWindow(before);
    Console.WriteLine("left");
    Message next;
    while (GetMessageW(out next, IntPtr.Zero, 0, 0) > 0) IsDialogMessageW(dialog, ref next);
  }
}
'@
[InactiveDialog]::Run("Inactive dialog")

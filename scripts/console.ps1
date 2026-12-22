# Reads the screen of, or sends input to, the console that another process is attached to.
# Request: one UTF-8 JSON object on stdin. Response: one UTF-8 JSON object on stdout.
# Keep this file ASCII-only: Windows PowerShell 5.1 decodes scripts without a BOM as ANSI.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$stdout = [Console]::OpenStandardOutput()
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Write-Response($value) {
  $bytes = $utf8.GetBytes((ConvertTo-Json -InputObject $value -Compress))
  $stdout.Write($bytes, 0, $bytes.Length)
  $stdout.Flush()
}

try {
  $reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
  $request = $reader.ReadToEnd() | ConvertFrom-Json

  $process = Get-Process -Id $request.pid -ErrorAction SilentlyContinue
  if (-not $process) { Write-Response @{ ok = $false; code = 'gone' }; exit 0 }
  # A recycled PID would send the text to an unrelated program.
  if ([string]$process.StartTime.ToFileTimeUtc() -ne [string]$request.procStart) {
    Write-Response @{ ok = $false; code = 'gone' }; exit 0
  }

  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class RemoteConsole {
  [StructLayout(LayoutKind.Sequential)] struct Coord { public short X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct Rect { public short Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] struct BufferInfo {
    public Coord Size, Cursor; public ushort Attributes; public Rect Window; public Coord MaxWindow;
  }
  [StructLayout(LayoutKind.Sequential)] struct Cell { public ushort Char, Attributes; }
  [StructLayout(LayoutKind.Explicit, Size = 20)] struct InputRecord {
    [FieldOffset(0)] public ushort EventType;
    [FieldOffset(4)] public int KeyDown;
    [FieldOffset(8)] public ushort Repeat;
    [FieldOffset(10)] public ushort VirtualKey;
    [FieldOffset(12)] public ushort ScanCode;
    [FieldOffset(14)] public ushort Char;
    [FieldOffset(16)] public uint ControlKeys;
  }

  [DllImport("kernel32.dll", SetLastError = true)] static extern bool FreeConsole();
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetConsoleMode(IntPtr handle, out uint mode);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetConsoleScreenBufferInfo(IntPtr handle, out BufferInfo info);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool WriteConsoleInputW(IntPtr handle, InputRecord[] records, uint count, out uint written);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool ReadConsoleOutputW(IntPtr handle, [Out] Cell[] cells, Coord size, Coord origin, ref Rect region);

  static readonly Dictionary<string, KeyValuePair<ushort, string>> Keys = new Dictionary<string, KeyValuePair<ushort, string>> {
    { "enter", new KeyValuePair<ushort, string>(0x0D, "\r") },
    { "esc", new KeyValuePair<ushort, string>(0x1B, "\x1b") },
    { "tab", new KeyValuePair<ushort, string>(0x09, "\t") },
    { "space", new KeyValuePair<ushort, string>(0x20, " ") },
    { "up", new KeyValuePair<ushort, string>(0x26, "\x1b[A") },
    { "down", new KeyValuePair<ushort, string>(0x28, "\x1b[B") },
    { "right", new KeyValuePair<ushort, string>(0x27, "\x1b[C") },
    { "left", new KeyValuePair<ushort, string>(0x25, "\x1b[D") },
  };

  public static void Attach(uint pid) {
    FreeConsole();
    if (!AttachConsole(pid)) throw new Win32Exception(Marshal.GetLastWin32Error());
  }

  static IntPtr Open(string name) {
    IntPtr handle = CreateFileW(name, 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    if (handle == new IntPtr(-1)) throw new Win32Exception(Marshal.GetLastWin32Error());
    return handle;
  }

  static void Send(IntPtr input, List<InputRecord> records) {
    for (int offset = 0; offset < records.Count; ) {
      InputRecord[] chunk = records.GetRange(offset, Math.Min(256, records.Count - offset)).ToArray();
      uint written;
      if (!WriteConsoleInputW(input, chunk, (uint)chunk.Length, out written)) throw new Win32Exception(Marshal.GetLastWin32Error());
      if (written == 0) throw new InvalidOperationException("console input was not accepted");
      offset += (int)written;
    }
  }

  static void Add(List<InputRecord> records, ushort virtualKey, char value) {
    for (int down = 1; down >= 0; down--) {
      InputRecord record = new InputRecord();
      record.EventType = 1; record.KeyDown = down; record.Repeat = 1;
      record.VirtualKey = virtualKey; record.Char = value;
      records.Add(record);
    }
  }

  public static void Press(string[] names) {
    IntPtr input = Open("CONIN$");
    try {
      uint mode;
      if (!GetConsoleMode(input, out mode)) throw new Win32Exception(Marshal.GetLastWin32Error());
      bool vt = (mode & 0x200) != 0;
      foreach (string name in names) {
        List<InputRecord> records = new List<InputRecord>();
        KeyValuePair<ushort, string> key;
        if (!Keys.TryGetValue(name, out key)) {
          foreach (char c in name) Add(records, 0, c);
        } else if (key.Value.Length == 1) {
          Add(records, key.Key, key.Value[0]);
        } else if (vt) {
          // Injected arrow keys are not translated to escape sequences for programs in VT input mode.
          foreach (char c in key.Value) Add(records, 0, c);
        } else {
          Add(records, key.Key, '\0');
        }
        Send(input, records);
        Thread.Sleep(120);
      }
    } finally { CloseHandle(input); }
  }

  public static void Paste(string text) {
    IntPtr input = Open("CONIN$");
    try {
      List<InputRecord> records = new List<InputRecord>();
      // Bracketed paste keeps line breaks inside the prompt from submitting it early.
      foreach (char c in "\x1b[200~" + text.Replace("\r\n", "\n").Replace('\n', '\r') + "\x1b[201~") Add(records, 0, c);
      Send(input, records);
    } finally { CloseHandle(input); }
  }

  public static string Screen() {
    IntPtr output = Open("CONOUT$");
    try {
      BufferInfo info;
      if (!GetConsoleScreenBufferInfo(output, out info)) throw new Win32Exception(Marshal.GetLastWin32Error());
      short width = (short)(info.Window.Right - info.Window.Left + 1);
      StringBuilder screen = new StringBuilder();
      for (short y = info.Window.Top; y <= info.Window.Bottom; y++) {
        Cell[] cells = new Cell[width];
        Coord size; size.X = width; size.Y = 1;
        Coord origin; origin.X = 0; origin.Y = 0;
        Rect region; region.Left = info.Window.Left; region.Right = info.Window.Right; region.Top = y; region.Bottom = y;
        if (!ReadConsoleOutputW(output, cells, size, origin, ref region)) throw new Win32Exception(Marshal.GetLastWin32Error());
        StringBuilder line = new StringBuilder();
        // 0x200 marks the second cell of a double-width character.
        foreach (Cell cell in cells) if ((cell.Attributes & 0x200) == 0) line.Append(cell.Char == 0 ? ' ' : (char)cell.Char);
        screen.Append(line.ToString().TrimEnd()).Append('\n');
      }
      return screen.ToString().Trim('\n');
    } finally { CloseHandle(output); }
  }
}
'@

  [RemoteConsole]::Attach([uint32]$request.pid)
  $response = @{ ok = $true }
  switch ($request.action) {
    'screen' { $response.screen = [RemoteConsole]::Screen() }
    'keys' { [RemoteConsole]::Press([string[]]@($request.keys)) }
    'submit' {
      [RemoteConsole]::Paste([string]$request.text)
      # Enter sent together with the paste is treated as part of the pasted text.
      Start-Sleep -Milliseconds 400
      [RemoteConsole]::Press([string[]]@('enter'))
    }
    default { throw "unknown action: $($request.action)" }
  }
  Write-Response $response
} catch {
  $inner = $_.Exception
  while ($inner.InnerException) { $inner = $inner.InnerException }
  $code = 'failed'
  if ($inner -is [System.ComponentModel.Win32Exception] -and $inner.NativeErrorCode -eq 5) { $code = 'denied' }
  Write-Response @{ ok = $false; code = $code; message = $inner.Message }
}

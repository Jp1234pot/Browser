param(
  [Parameter(Position=0)][string]$Command = "",
  [Parameter(Position=1)][string]$WorkingDirectory = "",
  [Parameter(Position=2, ValueFromRemainingArguments=$true)][string[]]$TargetArguments = @(),
  [switch]$Bootstrap,
  [string]$GatePath = "",
  [string]$SpecPath = ""
)
$ErrorActionPreference = "Stop"
$source = @'
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

public static class BrowserMcpJobRunner {
  [StructLayout(LayoutKind.Sequential)]
  struct BasicLimit {
    public long PerProcessUserTimeLimit;
    public long PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize;
    public UIntPtr MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass;
    public uint SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct IoCounters {
    public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
    public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ExtendedLimit {
    public BasicLimit BasicLimitInformation;
    public IoCounters IoInfo;
    public UIntPtr ProcessMemoryLimit;
    public UIntPtr JobMemoryLimit;
    public UIntPtr PeakProcessMemoryUsed;
    public UIntPtr PeakJobMemoryUsed;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct CpuRateControl {
    public uint ControlFlags;
    public uint CpuRate;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref ExtendedLimit info, uint length);
  [DllImport("kernel32.dll", EntryPoint="SetInformationJobObject", SetLastError=true)]
  static extern bool SetCpuRateInformation(IntPtr job, int infoClass, ref CpuRateControl info, uint length);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool CloseHandle(IntPtr handle);

  static string Quote(string value) {
    if (value.Length == 0) return "\"\"";
    if (value.IndexOfAny(new char[] {' ', '\t', '\n', '\v', '"'}) < 0) return value;
    var result = new System.Text.StringBuilder("\"");
    int slashes = 0;
    foreach (char c in value) {
      if (c == '\\') { slashes++; continue; }
      if (c == '"') { result.Append(new string('\\', slashes * 2 + 1)); result.Append('"'); slashes = 0; continue; }
      if (slashes > 0) { result.Append(new string('\\', slashes)); slashes = 0; }
      result.Append(c);
    }
    if (slashes > 0) result.Append(new string('\\', slashes * 2));
    result.Append('"');
    return result.ToString();
  }
  static Task[] Relay(Process child) {
    Task input = Console.OpenStandardInput().CopyToAsync(child.StandardInput.BaseStream).ContinueWith(t => { try { child.StandardInput.Close(); } catch {} });
    Task output = child.StandardOutput.BaseStream.CopyToAsync(Console.OpenStandardOutput());
    Task errorOutput = child.StandardError.BaseStream.CopyToAsync(Console.OpenStandardError());
    return new Task[] { input, output, errorOutput };
  }
  public static int RunTarget(string command, string[] args, string cwd) {
    var start = new ProcessStartInfo();
    start.FileName = command;
    start.Arguments = String.Join(" ", Array.ConvertAll(args, Quote));
    start.WorkingDirectory = String.IsNullOrEmpty(cwd) ? Environment.CurrentDirectory : cwd;
    start.UseShellExecute = false;
    start.CreateNoWindow = true;
    start.RedirectStandardInput = true;
    start.RedirectStandardOutput = true;
    start.RedirectStandardError = true;
    using (var child = new Process()) {
      child.StartInfo = start;
      if (!child.Start()) throw new InvalidOperationException("Could not start MCP process");
      Task[] relays = Relay(child);
      child.WaitForExit();
      try { Task.WaitAll(relays, 3000); } catch {}
      return child.ExitCode;
    }
  }
  static string Encode(string value) { return Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(value ?? "")); }
  public static int Run(string command, string[] args, string cwd, string scriptPath) {
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    if (job == IntPtr.Zero) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    string suffix = Guid.NewGuid().ToString("N");
    string specPath = Path.Combine(Path.GetTempPath(), "browser-mcp-" + suffix + ".spec");
    string gatePath = Path.Combine(Path.GetTempPath(), "browser-mcp-" + suffix + ".gate");
    try {
      var limits = new ExtendedLimit();
      limits.BasicLimitInformation.LimitFlags = 0x00002000 | 0x00000008 | 0x00000100 | 0x00000200;
      limits.BasicLimitInformation.ActiveProcessLimit = 64;
      limits.ProcessMemoryLimit = new UIntPtr(8UL * 1024UL * 1024UL * 1024UL);
      limits.JobMemoryLimit = new UIntPtr(8UL * 1024UL * 1024UL * 1024UL);
      if (!SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimit))))
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
      var cpu = new CpuRateControl();
      cpu.ControlFlags = 0x1 | 0x4;
      cpu.CpuRate = 5000;
      if (!SetCpuRateInformation(job, 15, ref cpu, (uint)Marshal.SizeOf(typeof(CpuRateControl))))
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());

      File.WriteAllLines(specPath, new string[] { Encode(command), Encode(cwd) }.Concat(args.Select(Encode)).ToArray());
      var start = new ProcessStartInfo();
      start.FileName = Process.GetCurrentProcess().MainModule.FileName;
      string[] bootstrapArgs = new string[] { "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-Bootstrap", "-GatePath", gatePath, "-SpecPath", specPath };
      start.Arguments = String.Join(" ", Array.ConvertAll(bootstrapArgs, Quote));
      start.UseShellExecute = false;
      start.CreateNoWindow = true;
      start.RedirectStandardInput = true;
      start.RedirectStandardOutput = true;
      start.RedirectStandardError = true;
      using (var bootstrap = new Process()) {
        bootstrap.StartInfo = start;
        if (!bootstrap.Start()) throw new InvalidOperationException("Could not start MCP Job Object bootstrap");
        if (!AssignProcessToJobObject(job, bootstrap.Handle)) {
          int error = Marshal.GetLastWin32Error();
          try { bootstrap.Kill(); } catch {}
          throw new System.ComponentModel.Win32Exception(error);
        }
        File.WriteAllText(gatePath, "ready");
        Task[] relays = Relay(bootstrap);
        bootstrap.WaitForExit();
        try { Task.WaitAll(relays, 3000); } catch {}
        return bootstrap.ExitCode;
      }
    } finally {
      CloseHandle(job);
      try { File.Delete(specPath); } catch {}
      try { File.Delete(gatePath); } catch {}
    }
  }
}
'@
Add-Type -TypeDefinition $source -Language CSharp
if ($Bootstrap) {
  while (-not [System.IO.File]::Exists($GatePath)) { Start-Sleep -Milliseconds 10 }
  $parts = [System.IO.File]::ReadAllLines($SpecPath) | ForEach-Object { [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($_)) }
  try { [System.IO.File]::Delete($SpecPath) } catch {}
  [string[]]$targetArgs = @()
  if ($parts.Length -gt 2) { $targetArgs = [string[]]$parts[2..($parts.Length - 1)] }
  $code = [BrowserMcpJobRunner]::RunTarget($parts[0], $targetArgs, $parts[1])
} else {
  $code = [BrowserMcpJobRunner]::Run($Command, $TargetArguments, $WorkingDirectory, $PSCommandPath)
}
exit $code

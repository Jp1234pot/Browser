param(
  [Parameter(Mandatory=$true)][string]$Command,
  [string]$WorkingDirectory = ""
)
$ErrorActionPreference = "Stop"
$source = @'
using System;
using System.Diagnostics;
using System.IO;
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
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref ExtendedLimit info, uint length);
  [StructLayout(LayoutKind.Sequential)]
  struct CpuRateControl {
    public uint ControlFlags;
    public uint CpuRate;
  }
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
  public static int Run(string command, string[] args, string cwd) {
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    if (job == IntPtr.Zero) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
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
        if (!AssignProcessToJobObject(job, child.Handle)) {
          int error = Marshal.GetLastWin32Error();
          try { child.Kill(); } catch {}
          throw new System.ComponentModel.Win32Exception(error);
        }
        Task input = Console.OpenStandardInput().CopyToAsync(child.StandardInput.BaseStream).ContinueWith(t => { try { child.StandardInput.Close(); } catch {} });
        Task output = child.StandardOutput.BaseStream.CopyToAsync(Console.OpenStandardOutput());
        Task errorOutput = child.StandardError.BaseStream.CopyToAsync(Console.OpenStandardError());
        child.WaitForExit();
        try { Task.WaitAll(new Task[] { input, output, errorOutput }, 3000); } catch {}
        return child.ExitCode;
      }
    } finally {
      CloseHandle(job);
    }
  }
}
'@
Add-Type -TypeDefinition $source -Language CSharp
$code = [BrowserMcpJobRunner]::Run($Command, [string[]]$args, $WorkingDirectory)
exit $code

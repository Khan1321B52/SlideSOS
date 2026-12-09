using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

internal sealed class Converter : IDisposable
{
    const int MaxBytes = 128 * 1024 * 1024;
    const int ChunkBytes = 192 * 1024;
    const int MaxFrame = 4 * (ChunkBytes / 3) + 1024;
    const int TimeoutMs = 120000;
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = MaxFrame, RecursionLimit = 8 };
    readonly Stream stdin = Console.OpenStandardInput();
    readonly Stream stdout = Console.OpenStandardOutput();
    string directory, inputPath, office, importFilter;
    FileStream input, pdf;
    int expected;

    static void Main()
    {
        using (var host = new Converter()) {
            try { host.Run(); }
            catch (Exception ex) {
                string error = ex is InvalidDataException ? ex.Message : "The local converter could not process the presentation.";
                try { host.Reply(false, "error", error); } catch (IOException) { }
            }
        }
    }

    void Run()
    {
        while (true) {
            byte[] header = new byte[4];
            int first = stdin.ReadByte();
            if (first < 0) return;
            header[0] = (byte)first;
            ReadExactly(stdin, header, 1, 3);
            int length = BitConverter.ToInt32(header, 0);
            Require(length > 0 && length <= MaxFrame, "Invalid request length.");
            byte[] frame = new byte[length];
            ReadExactly(stdin, frame, 0, length);
            var request = json.Deserialize<Dictionary<string, object>>(new UTF8Encoding(false, true).GetString(frame));
            Require(request != null, "Invalid request.");
            switch (StringField(request, "op")) {
                case "start": Start(request); break;
                case "write": Write(request); break;
                case "convert": ConvertToPdf(); break;
                case "read":
                    ReadPdf();
                    if (pdf.Position == pdf.Length) return;
                    break;
                default: throw new InvalidDataException("Unknown operation.");
            }
        }
    }

    static void Require(bool condition, string message)
    {
        if (!condition) throw new InvalidDataException(message);
    }

    static string StringField(Dictionary<string, object> fields, string name)
    {
        object value;
        Require(fields.TryGetValue(name, out value) && value is string, "Missing or invalid field: " + name);
        return (string)value;
    }

    static void ReadExactly(Stream stream, byte[] buffer, int offset, int length)
    {
        while (length > 0) {
            int count = stream.Read(buffer, offset, length);
            if (count == 0) throw new EndOfStreamException();
            offset += count;
            length -= count;
        }
    }

    void Reply(bool ok, string key, object value)
    {
        var fields = new Dictionary<string, object> { { "ok", ok } };
        if (key != null) fields.Add(key, value);
        byte[] encoded = Encoding.UTF8.GetBytes(json.Serialize(fields));
        stdout.Write(BitConverter.GetBytes(encoded.Length), 0, 4);
        stdout.Write(encoded, 0, encoded.Length);
        stdout.Flush();
    }

    void Start(Dictionary<string, object> request)
    {
        Require(directory == null, "The job already started.");
        string format = StringField(request, "format");
        Require(format == "ppt" || format == "pptx", "Unsupported format.");
        object size;
        Require(request.TryGetValue("size", out size) && size is int, "Invalid input size.");
        expected = (int)size;
        Require(expected > 0 && expected <= MaxBytes, "Input size exceeds limit.");
        foreach (var root in new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86 }) {
            string candidate = Path.Combine(Environment.GetFolderPath(root), "LibreOffice", "program", "soffice.com");
            if (Path.IsPathRooted(candidate) && File.Exists(candidate)) { office = candidate; break; }
        }
        Require(office != null, "Install LibreOffice in Program Files to convert presentations locally.");
        directory = Path.Combine(Path.GetTempPath(), "pdf-explainer-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory);
        inputPath = Path.Combine(directory, "input." + format);
        importFilter = format == "ppt" ? "MS PowerPoint 97" : "Impress MS PowerPoint 2007 XML";
        input = new FileStream(inputPath, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        Reply(true, null, null);
    }

    void Write(Dictionary<string, object> request)
    {
        Require(input != null, "Start a job before sending data.");
        string data = StringField(request, "data");
        Require(data.Length > 0 && data.Length <= ChunkBytes / 3 * 4, "Invalid input chunk length.");
        byte[] bytes;
        try { bytes = Convert.FromBase64String(data); }
        catch (FormatException) { throw new InvalidDataException("Invalid base64 data."); }
        Require(bytes.Length > 0 && input.Position + bytes.Length <= expected, "Input exceeds declared size.");
        input.Write(bytes, 0, bytes.Length);
        Reply(true, null, null);
    }

    void ConvertToPdf()
    {
        Require(input != null && input.Position == expected, "Input is incomplete or has already been converted.");
        input.Dispose();
        input = null;
        string profile = Path.Combine(directory, "profile");
        string userDir = Directory.CreateDirectory(Path.Combine(profile, "user")).FullName;
        File.WriteAllText(Path.Combine(userDir, "registrymodifications.xcu"),
            "<oor:items xmlns:oor=\"http://openoffice.org/2001/registry\">" +
            "<item oor:path=\"/org.openoffice.Office.Common/Security/Scripting\">" +
            "<prop oor:name=\"DisableMacrosExecution\" oor:op=\"fuse\"><value>true</value></prop>" +
            "<prop oor:name=\"MacroSecurityLevel\" oor:op=\"fuse\"><value>3</value></prop></item>" +
            "</oor:items>");
        string filter = "pdf:impress_pdf_Export:{\\\"ExportHiddenSlides\\\":{\\\"type\\\":\\\"boolean\\\",\\\"value\\\":\\\"true\\\"}}";
        var settings = new ProcessStartInfo(office,
            "-env:UserInstallation=" + new Uri(profile).AbsoluteUri + " --headless --nologo --nodefault --norestore" +
            " --infilter=\"" + importFilter + "\" --convert-to \"" + filter + "\" --outdir \"" + directory + "\" \"" + inputPath + "\"");
        settings.WorkingDirectory = directory;
        settings.UseShellExecute = false;
        settings.CreateNoWindow = true;
        settings.RedirectStandardOutput = true;
        settings.RedirectStandardError = true;
        settings.RedirectStandardInput = true;
        using (Process process = Process.Start(settings)) {
            process.StandardInput.Close();
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            if (!process.WaitForExit(TimeoutMs)) {
                KillTree(process);
                throw new InvalidDataException("Presentation conversion timed out.");
            }
            Require(process.ExitCode == 0, "LibreOffice could not convert the presentation.");
        }
        string output = Path.Combine(directory, "input.pdf");
        Require(File.Exists(output), "LibreOffice produced no PDF. The presentation may be damaged or password-protected.");
        pdf = File.OpenRead(output);
        Require(pdf.Length >= 5 && pdf.Length <= MaxBytes, "Invalid converted PDF size.");
        byte[] magic = new byte[5];
        ReadExactly(pdf, magic, 0, magic.Length);
        Require(Encoding.ASCII.GetString(magic) == "%PDF-", "Invalid converted PDF.");
        pdf.Position = 0;
        Reply(true, "size", pdf.Length);
    }

    static void KillTree(Process process)
    {
        var settings = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "taskkill.exe"),
            "/PID " + process.Id + " /T /F");
        settings.UseShellExecute = false;
        settings.CreateNoWindow = true;
        settings.RedirectStandardOutput = true;
        settings.RedirectStandardError = true;
        using (var killer = Process.Start(settings)) killer.WaitForExit(5000);
        if (!process.HasExited) process.Kill();
        process.WaitForExit(5000);
    }

    void ReadPdf()
    {
        Require(pdf != null, "Convert before reading.");
        byte[] bytes = new byte[(int)Math.Min(ChunkBytes, pdf.Length - pdf.Position)];
        ReadExactly(pdf, bytes, 0, bytes.Length);
        Reply(true, "data", Convert.ToBase64String(bytes));
    }

    public void Dispose()
    {
        if (input != null) input.Dispose();
        if (pdf != null) pdf.Dispose();
        if (directory == null) return;
        for (int attempt = 0; attempt < 4; attempt++) {
            try { Directory.Delete(directory, true); return; }
            catch (IOException) { Thread.Sleep(100); }
            catch (UnauthorizedAccessException) { Thread.Sleep(100); }
        }
    }
}

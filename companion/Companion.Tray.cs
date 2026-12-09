using System;
using System.Diagnostics;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading;
using System.Windows.Forms;

// Tray ownership, window lifetime, and menu actions are separate from credential/worker setup.
internal sealed partial class CompanionForm {
    private readonly NotifyIcon tray = new NotifyIcon();
    private readonly ContextMenuStrip trayMenu = new ContextMenuStrip();
    private readonly ToolStripMenuItem trayStatus = new ToolStripMenuItem(), trayAccount = new ToolStripMenuItem(), trayUpload = new ToolStripMenuItem();
    private readonly ToolStripMenuItem traySettings = new ToolStripMenuItem("Settings..."), trayStart = new ToolStripMenuItem(), trayStartup = new ToolStripMenuItem("Run at Windows sign-in"), trayExit = new ToolStripMenuItem("Exit Companion");
    private readonly Icon normalIcon = LoadCompanionIcon(SystemInformation.SmallIconSize), windowIcon = LoadCompanionIcon(SystemInformation.IconSize), warningIcon = (Icon)SystemIcons.Warning.Clone();
    private bool exitRequested, trayDisposed, hideAfterStart, attention, startupRegistered;
    private string lastUpload;
    private string lastBalloonTitle, lastBalloonText;   // what the last trade alert notification said (self-test)

    private static Icon LoadCompanionIcon(Size size) {
        using (var stream = typeof(CompanionProgram).Assembly.GetManifestResourceStream("KutzUI.Companion.ico")) {
            using (var source = new Icon(stream, size)) return (Icon)source.Clone();
        }
    }

    public bool CanStartHidden {
        get {
            try { return configurationLoaded && remember.Checked && !String.IsNullOrEmpty(KutzCredentialStore.Get(Target(Origin()))); }
            catch { return false; }
        }
    }
    public bool ShouldResume(bool legacyWatch) {
        return CanStartHidden && (hasPausePreference ? !pausedPreference : legacyWatch);
    }
    private void InitializeTray() {
        Icon = windowIcon;
        trayStatus.Enabled = trayAccount.Enabled = trayUpload.Enabled = false;
        trayMenu.Items.AddRange(new ToolStripItem[] { trayStatus, trayAccount, trayUpload, new ToolStripSeparator(), traySettings, trayStart, trayStartup });
        var exports = new ToolStripMenuItem("Open export folder");
        exports.Click += delegate {
            try { Directory.CreateDirectory(directory); Process.Start(new ProcessStartInfo(directory) { UseShellExecute = true }); }
            catch { SetStatus("Could not open the export folder.", true); ShowSettings(); }
        };
        trayMenu.Items.Add(exports);
        trayMenu.Items.Add(new ToolStripSeparator()); trayMenu.Items.Add(trayExit);
        traySettings.Click += delegate { ShowSettings(); };
        trayStart.Click += delegate {
            if (running || busy) Pause();
            else { Send("start"); if (!running && !busy) ShowSettings(); }
        };
        trayStartup.Click += delegate {
            try {
                bool enable = !startupRegistered;
                if (enable && (!remember.Checked || String.IsNullOrEmpty(KutzCredentialStore.Get(Target(Origin()))))) {
                    SetStatus("Connect and remember your key before enabling Windows sign-in startup.", true); ShowSettings(); return;
                }
                Startup(enable); startup.Checked = enable; UpdateTray();
            } catch { SetStatus("Could not change Windows sign-in startup.", true); ShowSettings(); }
        };
        trayExit.Click += delegate { exitRequested = true; Close(); };
        tray.DoubleClick += delegate { ShowSettings(); };
        tray.ContextMenuStrip = trayMenu;
        tray.Icon = normalIcon;
        tray.Visible = true;
        Resize += delegate { if (WindowState == FormWindowState.Minimized) HideToTray(); };
        UpdateTray();
    }
    public void ShowSettings() {
        if (closing || IsDisposed) return;
        hideAfterStart = false;
        ShowInTaskbar = true; WindowState = FormWindowState.Normal;
        Show(); BringToFront(); Activate();
    }
    public void HideToTray() {
        if (closing || IsDisposed) return;
        Hide(); ShowInTaskbar = false; WindowState = FormWindowState.Normal;
    }
    private void SetStatus(string text, bool needsAttention = false) {
        status.Text = text; attention = needsAttention; UpdateTray();
    }
    private void UpdateTray() {
        if (trayDisposed) return;
        string text = "KutzUI: " + status.Text;
        tray.Text = text.Substring(0, Math.Min(63, text.Length));
        trayStatus.Text = "Status: " + status.Text.Substring(0, Math.Min(160, status.Text.Length));
        trayAccount.Text = account.Text;
        trayUpload.Text = lastUpload == null ? "Last upload: none this session" : "Last upload: " + lastUpload;
        trayStart.Text = running || busy ? "Pause uploading" : "Start uploading";
        trayStartup.Checked = startupRegistered;
        tray.Icon = attention ? warningIcon : normalIcon;
    }
    private static string DisplayState(string state) {
        switch (state) {
            case "watching": return "Watching for game saves";
            case "uploading": return "Uploading inventory";
            case "retrying": return "Connection unavailable; retrying";
            case "attention": return "Needs attention";
            case "connected": return "Connected";
            case "paused": return "Paused";
            default: return state;
        }
    }
    // The site's words for a notification: untrusted. Control characters (and U+2028, U+2029) become spaces, a lone
    // surrogate U+FFFD, the ends are trimmed, and the text is cut to max UTF-16 units without splitting a pair.
    internal static string BalloonText(object value, int max) {
        string text = value as string ?? "";
        var clean = new StringBuilder(Math.Min(text.Length, max + 2));
        for (int i = 0; i < text.Length && clean.Length <= max + 1; i++) {
            char c = text[i];
            if (Char.IsHighSurrogate(c) && i + 1 < text.Length && Char.IsLowSurrogate(text[i + 1])) { clean.Append(c).Append(text[++i]); continue; }
            char piece = Char.IsSurrogate(c) ? '\uFFFD' : Char.IsControl(c) || c == '\u2028' || c == '\u2029' ? ' ' : c;
            if (clean.Length == 0 && Char.IsWhiteSpace(piece)) continue;   // leading blanks are not kept
            clean.Append(piece);
        }
        string result = clean.ToString().Trim();
        if (result.Length > max) {
            int cut = Char.IsHighSurrogate(result[max - 1]) ? max - 1 : max;
            result = result.Substring(0, cut).TrimEnd();
        }
        return result;
    }
    // One balloon from the tray icon for new trade alerts, only while the switch is on. Clicking it does nothing.
    // Windows keeps at most 63 characters of the title and 255 of the text.
    private void ShowTradeAlerts(Dictionary<string, object> message) {
        if (trayDisposed || closing || !tradeAlerts.Checked) return;
        string title = BalloonText(message.ContainsKey("title") ? message["title"] : null, 63);
        string text = BalloonText(message.ContainsKey("text") ? message["text"] : null, 255);
        if (title == "") title = "KutzGold trade alert";
        if (text == "") text = title;
        try { tray.ShowBalloonTip(10000, title, text, ToolTipIcon.Info); lastBalloonTitle = title; lastBalloonText = text; } catch {}
    }
    private void DisposeTray() {
        tray.Visible = false; tray.Dispose(); trayMenu.Dispose(); normalIcon.Dispose(); windowIcon.Dispose(); warningIcon.Dispose(); trayDisposed = true;
    }
    internal bool SiteMoveSelfTest(string saved) {
        var stored = ReadSettings();
        string expected = saved == "https://example.com" ? saved : WowSite;
        if (site.Text != expected || Convert.ToString(stored["base"]) != expected || Convert.ToInt32(stored["futureOption"]) != 42)
            throw new InvalidOperationException("A saved cr0m.com site must move to " + WowSite + " and be saved back; other sites and settings must stay.");
        return true;
    }
    // The trade alerts switch and notification, without a worker. Expects the settings file of the site-move test.
    internal bool TradeAlertsSelfTest() {
        if (!tradeAlerts.Checked || !tradeAlerts.Enabled) throw new InvalidOperationException("Trade alerts must default on and stay changeable.");
        string json1 = "{\"event\":\"alerts\",\"title\":\"Copper\\u0000 Bar\\n\",\"text\":\"" + new String('x', 400) + "\",\"count\":1,\"requestId\":" + requestId + "}";
        string before = status.Text;
        Receive(json1); Application.DoEvents();
        if (lastBalloonTitle != "Copper  Bar" || lastBalloonText != new String('x', 255) || status.Text != before || running || busy)
            throw new InvalidOperationException("An alert event must show one cleaned, cut notification and change no state.");
        lastBalloonTitle = lastBalloonText = null;
        Receive("{\"event\":\"alerts\",\"title\":\"Stale\",\"text\":\"x\",\"requestId\":" + (requestId + 1) + "}");
        if (lastBalloonTitle != null) throw new InvalidOperationException("An event of another request must be ignored.");
        tradeAlerts.Checked = false;
        var stored = ReadSettings();
        if (Convert.ToBoolean(stored["tradeAlerts"]) || Convert.ToInt32(stored["futureOption"]) != 42 || !stored.ContainsKey("base"))
            throw new InvalidOperationException("Turning trade alerts off must be saved at once without losing other settings.");
        Receive("{\"event\":\"alerts\",\"title\":\"Off\",\"text\":\"x\",\"requestId\":" + requestId + "}");
        if (lastBalloonTitle != null) throw new InvalidOperationException("No notification while trade alerts are off.");
        using (var reloaded = new CompanionForm(directory)) {
            if (reloaded.tradeAlerts.Checked) throw new InvalidOperationException("The trade alerts switch must load as saved.");
        }
        tradeAlerts.Checked = true;
        if (!Convert.ToBoolean(ReadSettings()["tradeAlerts"])) throw new InvalidOperationException("Turning trade alerts on must be saved.");
        string pair = "\uD83D\uDE00";
        if (BalloonText(null, 63) != "" || BalloonText(42, 63) != "" || BalloonText(" a\u2028b\u0007c\u0085 ", 63) != "a b c"
            || BalloonText("x\uD800y\uDC00", 63) != "x\uFFFDy\uFFFD" || BalloonText(new String('a', 62) + pair, 63) != new String('a', 62)
            || BalloonText(new String('a', 61) + pair, 63) != new String('a', 61) + pair || BalloonText(new String(' ', 500) + "z", 63) != "z")
            throw new InvalidOperationException("Notification text must be cleaned and cut without splitting a surrogate pair.");
        return true;
    }
    // Runs on Windows CI against the actual packaged worker. No real user credentials or startup entries are changed.
    internal bool TrayLifecycleSelfTest() {
        if (Icon != windowIcon || tray.Icon != normalIcon || normalIcon.Size != SystemInformation.SmallIconSize)
            throw new InvalidOperationException("Window and tray must use the packaged Companion icon at the correct size.");
        SetStatus("Test attention", true);
        if (tray.Icon != warningIcon) throw new InvalidOperationException("Attention must retain the warning icon.");
        SetStatus("Test ready");
        if (tray.Icon != normalIcon) throw new InvalidOperationException("Clearing attention must restore the Companion icon.");
        ShowSettings(); Application.DoEvents();
        EnsureWorker(); int pid = worker.Id;
        Close(); Application.DoEvents();
        if (IsDisposed || Visible || ShowInTaskbar || !tray.Visible || worker.HasExited) throw new InvalidOperationException("Closing settings must hide the window and retain the tray and worker.");
        traySettings.PerformClick(); Application.DoEvents();
        if (!Visible || !ShowInTaskbar) throw new InvalidOperationException("The tray Settings action must restore the window.");
        bool previousStartup = startup.Checked;
        WriteSettings(new Dictionary<string, object> { { "version", 1 }, { "paused", false }, { "futureOption", 42 } });
        // Exercise Pause directly: it must preserve the sign-in preference.
        Pause(); Application.DoEvents();
        var stored = ReadSettings();
        if (!Convert.ToBoolean(stored["paused"]) || Convert.ToInt32(stored["futureOption"]) != 42) throw new InvalidOperationException("Pause must persist without losing other settings.");
        if (startup.Checked != previousStartup || worker.HasExited) throw new InvalidOperationException("Pause must retain the worker and sign-in preference.");
        WindowState = FormWindowState.Minimized; Application.DoEvents();
        if (Visible || ShowInTaskbar || !tray.Visible) throw new InvalidOperationException("Minimize must hide the window into the tray.");
        traySettings.PerformClick(); Application.DoEvents();
        if (!Visible) throw new InvalidOperationException("Settings must reopen after minimize.");
        trayExit.PerformClick(); Application.DoEvents();
        if (!IsDisposed || !trayDisposed) throw new InvalidOperationException("Exit must dispose the window and tray icon.");
        try { using (var remaining = Process.GetProcessById(pid)) { if (!remaining.HasExited) throw new InvalidOperationException("Exit must stop the worker process."); } }
        catch (ArgumentException) {}
        return true;
    }
}

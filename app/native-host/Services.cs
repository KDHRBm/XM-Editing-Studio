using System;
using System.IO;
using System.Text;
using System.Linq;
using System.Drawing;
using System.Diagnostics;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace XM.Native {
    internal sealed partial class StudioHost {
        private Engine jyEngine, watermarkEngine, periodEngine;
        private readonly JianyingMcp jianyingMcp = new JianyingMcp();
        private bool mcpOpening;
        private object jyState = J.Obj("ready", false, "status", "引擎准备中", "queue", new object[0]);
        private CancellationTokenSource subtitleClose;
        private WebView2 jyAiView;
        private readonly HttpClient http = new HttpClient(new HttpClientHandler { AutomaticDecompression = System.Net.DecompressionMethods.GZip | System.Net.DecompressionMethods.Deflate }) { Timeout = Timeout.InfiniteTimeSpan };
        private readonly ConcurrentDictionary<string, CancellationTokenSource> requests = new ConcurrentDictionary<string, CancellationTokenSource>();
        private readonly Dictionary<string, Task> aiReady = new Dictionary<string, Task>();
        private readonly Dictionary<string, string> aiErrors = new Dictionary<string, string>();
        private readonly HashSet<string> aiLoading = new HashSet<string>();
        private int aiLayoutGeneration;
        private string requestedAi = "";
        private readonly WebAIInputGate aiInput = new WebAIInputGate();
        private void InitServices() {
            http.DefaultRequestHeaders.UserAgent.ParseAdd("XM-Editing-Studio/" + Version);
            string jy = Path.Combine(BaseDir, "resources", "jianying");
            jyEngine = new Engine(Path.Combine(jy, "JianYingEngine.exe"), "--data-dir " + J.Quote(Path.Combine(DataDir, "jianying-ai", "settings")), J.Str(J.Read(Path.Combine(jy, "engine.json"), null), "sha256"));
            jyEngine.Event = message => Ui(() => HandleEngineEvent(message));
            string wm = Path.Combine(BaseDir, "resources", "watermark");
            watermarkEngine = new Engine(Path.Combine(wm, "WatermarkEngine.exe"), "", J.Str(J.Read(Path.Combine(wm, "engine.json"), null), "sha256"));
            watermarkEngine.Event = message => Ui(() => WatermarkProgress(message));
            string period = Path.Combine(BaseDir, "resources", "helpers", "PeriodKeeper.exe");
            periodEngine = new Engine(period, "--parent-pid " + Process.GetCurrentProcess().Id, J.Str(J.Read(Path.Combine(BaseDir, "resources", "native-manifest.json"), null), "periodSha256"));
            InitClipboard(); InitLibrary(); InitCompanion(); InitWatermark();
            browserWatermark = new BrowserWatermark(ClientDir, DataDir);
        }
        private async Task StopServices() {
            jianyingMcp.Dispose();
            CancelLocalCut();
            CancelBatchScore();
            var finishingScore = batchScoreTask;
            if (finishingScore != null) {
                try { await finishingScore; }
                catch (OperationCanceledException) { }
                catch (Exception e) { Log("batch-score shutdown: " + e.GetType().Name); }
            }
            var finishingCut = localCutTask;
            if (finishingCut != null) {
                try { await finishingCut; }
                catch (OperationCanceledException) { }
                catch (Exception e) { Log("local-cut shutdown: " + e.GetType().Name); }
            }
            aiInput.Invalidate();
            StopLocalModels();
            StopVoice();
            CancelVideoRepair();
            foreach (var item in requests) item.Value.Cancel();
            browserWatermark.Dispose();
            updateClosing.Cancel();
            if (wmRunning) { wmCancelled = true; try { await watermarkEngine.Call("cancel", null, false, 5000, true); } catch {} }
            if (wmTask != null) await wmTask;
            if (videoRepairTask != null) await videoRepairTask;
            await StopCompanion(); StopClipboard();
            if (progressWindow != null) progressWindow.Dispose();
            jyEngine.Dispose(); watermarkEngine.Dispose(); periodEngine.Dispose(); localModelHttp.Dispose(); http.Dispose();
        }
        private async Task<object> Dispatch(WebView2 sender, string command, Dictionary<string, object> p) {
            switch (command) {
                case "window-control": return WindowControl(sender, J.Str(p, "action"));
                case "notify": Notify(J.Str(p, "message")); return true;
                case "progress-message": if (currentProgress != null) { J.Map(currentProgress)["message"] = J.Str(p, "message"); ShowProgress(currentProgress); } return true;
                case "batch-progress": if (sender != MainView) throw new Exception("此操作仅允许在工作台执行。"); BatchProgress(J.Get(p, "progress")); return true;
                case "titlebar-theme": {
                    var value = J.Str(p, "theme");
                    if (!System.Text.RegularExpressions.Regex.IsMatch(value, "^[a-z0-9-]{1,40}$")) throw new Exception("无效的主题。");
                    theme = value; themeLight = J.Bool(p, "light"); MainWindow.Palette(!themeLight); Emit("bos:companion-theme", theme, PanelView); await UpdateMainPalette(); await UpdatePanelPalette(); await UpdateProgressPalette(); return true;
                }
                case "http-fetch": return await Fetch(p);
                case "http-cancel": { CancellationTokenSource token; if (requests.TryGetValue(J.Str(p, "requestId"), out token)) token.Cancel(); return null; }
                case "choose-directory": return ChooseFolder(J.Str(p, "initialFolder"));
                case "read-cache": return J.Obj("ok", true, "data", J.Read(CachePath(p), null));
                case "write-cache": { string path = CachePath(p); J.Save(path, J.Get(p, "data")); return J.Obj("ok", true, "path", path); }
                case "download-audio": return await DownloadAudio(p);
                case "export-script-materials": return await ExportMaterials(p);
                case "music-library-list": return await ReadLibrary();
                case "music-library-refresh": return await RefreshLibrary();
                case "music-library-connect": { string folder = ChooseFolder(); return folder.Length > 0 ? await ConnectMusicFolders(new[] { folder }) : await ReadLibrary(); }
                case "music-library-disconnect": { await WaitForLibraryScan(); musicRoots.RemoveAll(root => J.Hash(root.ToLowerInvariant()) == J.Str(p, "id")); SaveLibrary(); return await RefreshLibrary(); }
                case "prepare-music-drag": return PrepareDrag(p);
                case "start-music-drag": { string path = ResolveDrag(J.Str(p, "token")); BrowserInput.PrepareNativeDrag(sender); sender.DoDragDrop(new DataObject(DataFormats.FileDrop, new[] { path }), DragDropEffects.Copy); return null; }
                case "period-status": return await PeriodStatus("status");
                case "period-probe": return await PeriodStatus("probe");
                case "period-enabled": return await ConfigurePeriod(J.Bool(p, "enabled"), J.Str(p, "mode", "compatible"), false);
                case "period-batch-enabled": return await ConfigurePeriod(J.Bool(p, "enabled"), "compatible", true);
                case "period-copy": return await CopySubtitle(J.Str(p, "text"), J.Map(J.Get(p, "options")));
                case "clipboard-text": await WriteClipboard(J.Str(p, "text"), J.Str(p, "text")); return true;
                case "batch-score":
                    if (sender != MainView || Exiting) throw new InvalidOperationException("请在主窗口使用自动配乐。");
                    return await BatchScoreAction(J.Str(p, "action"), J.Get(p, "input"));
                case "local-cut":
                    if (sender != MainView || Exiting) throw new InvalidOperationException("请在主窗口使用指令剪辑。");
                    return await LocalCutAction(J.Str(p, "action"), J.Get(p, "input"));
                case "jianying-mcp": {
                    if (sender != MainView || Exiting) throw new InvalidOperationException("请在剪辑台主窗口连接剪映。");
                    bool opening = J.Str(p, "action") == "open";
                    if (mcpOpening || (opening && (J.Bool(jyState, "recording") || J.Get(jyState, "modal") != null)))
                        throw new InvalidOperationException("请先完成当前剪映操作，再切换草稿。");
                    if (J.Str(p, "action") != "status" && (subtitleClose != null || J.Bool(jyState, "busy")))
                        throw new InvalidOperationException("剪映批量工具正在运行，请等待任务完成。");
                    if (!opening) return await jianyingMcp.Call(p);
                    mcpOpening = true;
                    try { return await jianyingMcp.Call(p); }
                    finally { mcpOpening = false; }
                }
                case "jianying-action": {
                    string action = J.Str(p, "action");
                    if (mcpOpening && action != "status" && action != "stop")
                        throw new InvalidOperationException("剪映正在打开草稿，请稍候。");
                    if (!new[] { "status", "stop", "modal", "scan", "wizard", "export", "extract", "fonts", "unhide", "restore_punctuation", "replace_subtitle_text", "split_long_subtitles", "paths", "files", "preview", "rename", "settings", "select_template", "rename_template", "delete_template", "ai_result", "recording_capture_ready", "scan_capture_ready" }.Contains(action)) throw new Exception("无效的剪映操作。");
                    if (subtitleClose != null) {
                        if (action == "stop") subtitleClose.Cancel();
                        else if (action != "status") throw new InvalidOperationException("字幕工程正在等待剪映退出，请稍候。");
                        var closing = new Dictionary<string, object>(J.Map(jyState));
                        closing["busy"] = true;
                        closing["status"] = "正在等待剪映退出…";
                        return closing;
                    }
                    if (SubtitleActionNeedsClose(action)) return await RunSubtitleAction(action, J.Get(p, "args"));
                    if (action == "scan") webScanActive = J.Bool(J.Get(p, "args"), "webScan");
                    if (action == "scan" || action == "preview" && J.Bool(J.Get(p, "args"), "ai")) jyAiView = sender;
                    try { jyState = await jyEngine.Call(action, J.Get(p, "args")); return jyState; }
                    catch { if (action == "scan") webScanActive = false; throw; }
                }
                case "jianying-files": return ChooseFiles("视频、音频和字幕|*.mp4;*.mov;*.avi;*.mkv;*.mp3;*.wav;*.srt;*.ass|所有文件|*.*");
                case "video-repair-files": return ChooseFiles(VideoRepair.VideoFilter);
                case "video-repair": return await VideoRepairAction(J.Str(p, "action"), J.Get(p, "input"));
                case "progress-action": return await ProgressAction(J.Str(p, "action"));
                case "web-ai-layout": return await LayoutAI(p);
                case "web-ai-action": return await AIAction(p);
                case "web-ai-run": return await RunAI(p);
                case "web-ai-cancel": aiInput.Cancel(J.Str(p, "requestId")); return null;
                case "quick-launch": return await QuickLaunch(J.Str(p, "action"), J.Get(p, "value"));
                case "watermark-action": return await WatermarkAction(J.Str(p, "action"), J.Get(p, "value"));
                case "watermark-browsers": return BrowserWatermark.Discover().Select(x => J.Obj("id", J.Str(x, "id"), "name", J.Str(x, "name"), "available", J.Bool(x, "available"))).ToArray();
                case "companion-action": return await CompanionAction(J.Str(p, "action"), J.Get(p, "value"));
                case "updater-status": return updater;
                case "updater-action": return await UpdateAction(J.Str(p, "action"));
                case "local-model-action": return await LocalModelAction(J.Str(p, "action"), J.Str(p, "model"), J.Get(p, "settings"));
                case "voice-action": if (sender != MainView) throw new Exception("请在工作台音频克隆页面操作。"); return await VoiceAction(J.Str(p, "action"), J.Get(p, "value"));
                default: throw new Exception("未知本机操作：" + command);
            }
        }
        internal static bool SubtitleActionNeedsClose(string action) {
            return action == "extract" || action == "fonts" || action == "unhide" || action == "restore_punctuation" || action == "split_long_subtitles";
        }
        private async Task<object> RunSubtitleAction(string action, object args) {
            using (var close = new CancellationTokenSource()) {
                subtitleClose = close;
                try {
                    jyState = await jyEngine.Call("status");
                    if (J.Bool(jyState, "busy") || J.Bool(jyState, "recording") || J.Get(jyState, "modal") != null)
                        throw new InvalidOperationException("请先完成或中断当前剪映任务。");
                    if (!Directory.Exists(J.Str(jyState, "draftDir"))) throw new InvalidOperationException("请先选择存在的草稿目录。");
                    string selected = J.Str(quickSettings ?? J.Map(J.Read(Path.Combine(DataDir, "quick-launch.json"), null)), "selected");
                    await Task.Run(() => CloseJianyingForSubtitles(selected, close.Token));
                    close.Token.ThrowIfCancellationRequested();
                    jyState = await jyEngine.Call(action, args);
                    return jyState;
                } catch (OperationCanceledException) {
                    return jyState;
                } finally { subtitleClose = null; }
            }
        }
        private string ChooseFolder(string initialFolder = "") { return ModernFolderPicker.ShowDialog(MainWindow.Handle, "选择文件夹", initialFolder); }
        private string[] ChooseFiles(string filter) { using (var dialog = new OpenFileDialog { Multiselect = true, Filter = filter }) return dialog.ShowDialog(MainWindow) == DialogResult.OK ? dialog.FileNames : new string[0]; }
        private static string CachePath(object p) { string directory = J.Str(p, "directory"), name = J.Str(p, "fileName", "music-cache.json"); if (!Path.IsPathRooted(directory) || name.Length == 0 || Path.GetFileName(name) != name) throw new Exception("无效的保存路径。"); return J.Under(directory, name); }
        private async Task<object> Fetch(Dictionary<string, object> p) {
            string url = J.Str(p, "url"), id = J.Str(p, "requestId", Guid.NewGuid().ToString("N"));
            if (!Http(url)) throw new Exception("只支持 HTTP 或 HTTPS 请求。");
            Uri parsed = new Uri(url);
            bool localRequest = parsed.Scheme == Uri.UriSchemeHttp && parsed.Host == "127.0.0.1" && parsed.Port == LocalModelPort.Default;
            if (localRequest) BeginLocalInference();
            try {
            if (localRequest) {
                await StartLocalModelServer();
                if (!OwnsLocalModelListener()) throw new Exception("剪辑台的本地服务已断开，请重新启动后再试。");
                url = new UriBuilder(parsed) { Port = localModelPort }.Uri.AbsoluteUri;
            }
            using (var cts = new CancellationTokenSource(Math.Min(900000, Math.Max(1000, (int)J.Num(p, "timeout", 240000))))) {
                if (!requests.TryAdd(id, cts)) throw new Exception("重复的请求编号。");
                try {
                    using (var req = new HttpRequestMessage(new HttpMethod(J.Str(p, "method", "GET")), url)) {
                        string body = J.Str(p, "body"); if (body.Length > 12 * 1024 * 1024) throw new Exception("请求过大。");
                        if (req.Method != HttpMethod.Get && req.Method != HttpMethod.Head) req.Content = new StringContent(body, Encoding.UTF8, "application/json");
                        foreach (var header in J.Map(J.Get(p, "headers"))) {
                            if (new[] { "host", "content-length", "connection", "transfer-encoding" }.Contains(header.Key.ToLowerInvariant())) continue;
                            if (!req.Headers.TryAddWithoutValidation(header.Key, Convert.ToString(header.Value)) && req.Content != null) { req.Content.Headers.Remove(header.Key); req.Content.Headers.TryAddWithoutValidation(header.Key, Convert.ToString(header.Value)); }
                        }
                        using (var response = await (localRequest ? localModelHttp : http).SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cts.Token)) {
                            using (var stream = await response.Content.ReadAsStreamAsync()) using (var memory = new MemoryStream()) {
                                var buffer = new byte[32768]; int count;
                                while ((count = await stream.ReadAsync(buffer, 0, buffer.Length, cts.Token)) > 0) { if (memory.Length + count > 24 * 1024 * 1024) throw new Exception("接口返回内容过大。"); memory.Write(buffer, 0, count); }
                                var headers = response.Headers.Concat(response.Content.Headers).ToDictionary(x => x.Key.ToLowerInvariant(), x => (object)string.Join(", ", x.Value));
                                return J.Obj("ok", response.IsSuccessStatusCode, "status", (int)response.StatusCode, "body", Encoding.UTF8.GetString(memory.ToArray()), "headers", headers);
                            }
                        }
                    }
                } catch (OperationCanceledException) { throw new Exception("请求已取消或超时。"); }
                finally { CancellationTokenSource removed; requests.TryRemove(id, out removed); }
            }
            } finally { if (localRequest) EndLocalInference(); }
        }
        private async Task<object> LayoutAI(object p) {
            int generation = ++aiLayoutGeneration;
            if (!J.Bool(p, "visible")) {
                aiInput.Invalidate(); requestedAi = activeAi = "";
                foreach (var value in aiViews.Values) BrowserInput.Hide(value, MainView);
                return null;
            }
            string provider = J.Str(p, "provider"); if (provider != "deepseek" && provider != "doubao" && provider != "qwen" && provider != "kimi" && provider != "dsh") throw new Exception("无效的网页模型。");
            OfficialAIUrl(provider); // Validate configuration before creating a browser.
            if (requestedAi != provider) { requestedAi = provider; aiInput.Invalidate(); }
            WebView2 view;
            if (!aiViews.TryGetValue(provider, out view)) {
                view = new RoundedWebView { Visible = false, DefaultBackgroundColor = Color.White }; aiViews[provider] = view; MainWindow.Controls.Add(view);
                aiReady[provider] = InitializeAI(view, provider);
            }
            await aiReady[provider];
            if (generation != aiLayoutGeneration) return AIState(provider);
            foreach (var item in aiViews.Values) if (item != view) BrowserInput.Hide(item, MainView);
            object bounds = J.Get(p, "bounds"); double zoom = MainView.ZoomFactor;
            using (var graphics = MainWindow.CreateGraphics()) zoom *= graphics.DpiX / 96.0;
            int x = MainView.Left + Math.Max(0, (int)Math.Round(J.Num(bounds, "x") * zoom));
            int y = MainView.Top + Math.Max((int)Math.Round(36 * zoom), (int)Math.Round(J.Num(bounds, "y") * zoom));
            int width = Math.Max(0, Math.Min(MainView.Right - x, (int)Math.Round(J.Num(bounds, "width") * zoom)));
            int height = Math.Max(0, Math.Min(MainView.Bottom - y, (int)Math.Round(J.Num(bounds, "height") * zoom)));
            var rectangle = new Rectangle(x, y, width, height);
            ((RoundedWebView)view).RadiusPixels = (int)Math.Round(Math.Max(0,Math.Min(40,J.Num(p,"cornerRadius",18))) * zoom);
            if (view.Bounds != rectangle) view.Bounds = rectangle;
            bool visible = width > 100 && height > 80, changed = view.Visible != visible || activeAi != provider;
            if (!visible) { aiInput.Invalidate(); BrowserInput.Hide(view, MainView); }
            else if (!view.Visible) view.Show();
            if (visible && changed) view.BringToFront(); activeAi = visible ? provider : "";
            return AIState(provider);
        }
        private string OfficialAIUrl(string provider) {
            if (provider == "deepseek") return "https://chat.deepseek.com/";
            if (provider == "doubao") return "https://www.doubao.com/chat/";
            if (provider == "qwen") return "https://www.qianwen.com/";
            if (provider == "kimi") return "https://www.kimi.com/";
            if (provider == "dsh") { if (DshEntry().Length == 0) throw new Exception("请先填写并保存公司 DSH 入口地址。"); return CompanyDSH.Normalize(DshEntry()); }
            throw new Exception("无效的网页模型。");
        }
        private async Task InitializeAI(WebView2 view, string provider) {
            aiLoading.Add(provider);
            string entry = OfficialAIUrl(provider);
            string partition = provider == "dsh" ? "company-dsh-" + J.Hash(new Uri(entry).GetLeftPart(UriPartial.Authority)).Substring(0, 16) : "official-" + provider;
            await InitializeView(view, partition, entry, false, provider == "dsh" ? (Func<string, bool>)(value => CompanyDSH.Navigation(entry, value)) : null, provider == "dsh" ? (Func<string, bool>)(value => CompanyDSH.Workspace(entry, value)) : null);
            view.CoreWebView2.NavigationStarting += (s, e) => { if (activeAi == provider) aiInput.Invalidate(); aiLoading.Add(provider); aiErrors[provider] = ""; };
            view.CoreWebView2.NavigationCompleted += (s, e) => { aiLoading.Remove(provider); aiErrors[provider] = e.IsSuccess ? "" : "网页加载失败：" + e.WebErrorStatus + "，可刷新重试。"; };
        }
        private object AIState(string provider) { WebView2 view; string error; aiErrors.TryGetValue(provider, out error); bool found = aiViews.TryGetValue(provider, out view); return J.Obj("provider", provider, "visible", found && view.Visible && activeAi == provider, "loading", aiLoading.Contains(provider), "url", found && view.CoreWebView2 != null ? view.CoreWebView2.Source : "", "error", error ?? ""); }
        private async Task<object> AIAction(object p) {
            string provider = J.Str(p, "provider"), action = J.Str(p, "action"); WebView2 view;
            if (provider == "dsh" && action == "config") return DshConfig();
            if (provider == "dsh" && action == "configure") return SaveDshEntry(J.Str(p, "url"));
            if (action == "external") { OpenPath(OfficialAIUrl(provider)); return J.Obj("external", true); }
            if (!aiViews.TryGetValue(provider, out view) || view.CoreWebView2 == null) throw new Exception("请先打开 AI 页面。");
            if (action == "reload") view.CoreWebView2.Reload();
            if (action == "home") view.CoreWebView2.Navigate(OfficialAIUrl(provider));
            await Task.Yield(); return AIState(provider);
        }
        private async Task<object> RunAI(object p) {
            string provider = J.Str(p, "provider"); WebView2 view;
            if (provider == "qwen" || provider == "kimi") return J.Obj("state", "manual", "message", "请在 " + (provider == "qwen" ? "千问" : "Kimi") + " 官网手动发送并复制回答到剪辑台导入。");
            if (activeAi != provider || !aiViews.TryGetValue(provider, out view) || !view.Visible || view.CoreWebView2 == null) throw new Exception("请在内嵌官方页面完成登录。");
            Uri uri;
            if (provider == "dsh") {
                if (!CompanyDSH.Workspace(DshEntry(), view.CoreWebView2.Source)) return J.Obj("state", "login", "message", "请在公司入口完成飞书登录并进入 DSH 对话页。");
            } else if (!Uri.TryCreate(view.CoreWebView2.Source, UriKind.Absolute, out uri) || uri.Scheme != "https" || !(provider == "deepseek" ? uri.Host == "chat.deepseek.com" : uri.Host == "www.doubao.com" || uri.Host == "doubao.com")) return J.Obj("state", "login", "message", "请在官网完成登录。");
            string script = J.Str(p, "script"); if (script.Length > 16 * 1024 * 1024) throw new Exception("截图内容过大。");
            return await aiInput.Run(J.Str(p, "requestId"),
                async () => J.Decode(await view.CoreWebView2.ExecuteScriptAsync(script)),
                () => !Exiting && activeAi == provider && requestedAi == provider && !view.IsDisposed && view.Visible && view.CoreWebView2 != null,
                check => WebAIInputGate.SendEnter(view.CoreWebView2, check));
        }
    }
}

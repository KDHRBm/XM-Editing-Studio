using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace XM.Native {
    // The renderer never chooses an executable, an MCP method or arbitrary tool arguments.
    internal sealed class JianyingMcp : IDisposable {
        readonly SemaphoreSlim serial = new SemaphoreSlim(1, 1);
        readonly object gate = new object();
        Process process;
        StreamWriter input;
        bool disposed;
        int sequence, toolCount;
        string version, confirmationId;
        object resumeArgs;
        DateTime expires;

        public async Task<object> Call(Dictionary<string, object> p) {
            string action = J.Str(p, "action");
            if (action != "status" && action != "list" && action != "state" && action != "open" && action != "subtitles")
                throw new Exception("不支持此剪映 MCP 操作。");
            if (action == "subtitles" && string.IsNullOrWhiteSpace(J.Str(p, "projectId")))
                throw new Exception("请先读取当前草稿。");
            if (!await serial.WaitAsync(8000).ConfigureAwait(false)) throw new Exception("剪映 MCP 正忙，请稍后重试。");
            try {
                return await Task.Run(async () => {
                    await Connect();
                    var response = J.Obj("version", version, "toolCount", toolCount);
                    if (action == "list") await Projects(p, response);
                    else if (action == "state") CopyState(await State(), response);
                    else if (action == "subtitles") await Subtitles(p, response);
                    else if (action == "open") await Open(p, response);
                    return (object)response;
                }).ConfigureAwait(false);
            } catch (IOException) {
                Close();
                throw new Exception("剪映 MCP 连接已断开，请检查剪映状态后重新连接。");
            } finally { serial.Release(); }
        }

        async Task Connect() {
            lock (gate) {
                if (disposed) throw new ObjectDisposedException("JianyingMcp");
                if (process != null && !process.HasExited) return;
                Close();
                string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), @".codex\tools\jianying-mcp");
                string node = Path.Combine(root, "node.exe");
                string script = Path.Combine(root, @"node_modules\@capcut\jianying-mcp\bin\jianying-mcp.cjs");
                if (!File.Exists(node) || !File.Exists(script))
                    throw new Exception("当前 Windows 用户未安装剪映 MCP，请先配置本机连接器。");
                var info = new ProcessStartInfo(node, J.Quote(script)) {
                    WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
                    RedirectStandardOutput = true, RedirectStandardInput = true, RedirectStandardError = true,
                    StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
                };
                info.EnvironmentVariables.Remove("NODE_OPTIONS");
                info.EnvironmentVariables.Remove("NODE_PATH");
                process = Process.Start(info);
                process.BeginErrorReadLine();
                input = new StreamWriter(process.StandardInput.BaseStream, new UTF8Encoding(false)) { AutoFlush = true };
            }
            try {
                object init = await Rpc("initialize", J.Obj("protocolVersion", "2025-06-18", "capabilities", J.Obj(),
                    "clientInfo", J.Obj("name", "XMEditingStudio", "version", "1.0.0")));
                version = J.Str(J.Get(init, "serverInfo"), "version");
                input.WriteLine(J.Encode(J.Obj("jsonrpc", "2.0", "method", "notifications/initialized")));
                var tools = J.Arr(J.Get(await Rpc("tools/list", J.Obj()), "tools")).Select(t => J.Str(t, "name")).ToArray();
                if (!tools.Contains("list_projects") || !tools.Contains("get_jianying_state") || !tools.Contains("open_project"))
                    throw new Exception("当前剪映 MCP 缺少草稿工具，请更新连接器。");
                toolCount = tools.Length;
            } catch { Close(); throw; }
        }

        async Task<object> Rpc(string method, object args) {
            int id = ++sequence;
            var reader = process.StandardOutput;
            var writer = input;
            writer.WriteLine(J.Encode(J.Obj("jsonrpc", "2.0", "id", id, "method", method, "params", args)));
            using (var cts = new CancellationTokenSource()) {
                var timeout = Task.Delay(30000, cts.Token);
                try {
                    while (true) {
                        var read = reader.ReadLineAsync();
                        if (await Task.WhenAny(read, timeout) != read) {
                            Close();
                            throw new TimeoutException("剪映 MCP 响应超时，请先核对当前草稿。");
                        }
                        string line = await read;
                        if (line == null) throw new IOException();
                        object msg;
                        try { msg = J.Decode(line); } catch (ArgumentException) { continue; }
                        if (J.Str(msg, "method") == "ping") {
                            writer.WriteLine(J.Encode(J.Obj("jsonrpc", "2.0", "id", J.Get(msg, "id"), "result", J.Obj())));
                            continue;
                        }
                        if (J.Get(msg, "method") != null || J.Num(msg, "id") != id) continue;
                        if (J.Get(msg, "error") != null || J.Get(msg, "result") == null)
                            throw new Exception("剪映 MCP 协议请求失败，请检查连接器版本。");
                        return J.Get(msg, "result");
                    }
                } finally { cts.Cancel(); }
            }
        }

        async Task<object> Tool(string name, object args) {
            object rpc = await Rpc("tools/call", J.Obj("name", name, "arguments", args));
            object data = J.Get(rpc, "structuredContent");
            if (data == null) {
                string text = J.Str(J.Arr(J.Get(rpc, "content")).FirstOrDefault(), "text").Trim();
                if (text.StartsWith("{")) data = J.Decode(text);
            }
            if (data == null || (J.Bool(rpc, "isError") && J.Get(data, "code") == null))
                throw new Exception("剪映 MCP 没有返回有效结果，请检查剪映登录和授权状态。");
            return data;
        }

        static void Check(object data) {
            string code = J.Str(data, "code");
            switch (code) {
                case "client_upgrade_required": throw new Exception("剪映专业版版本过低，请先升级。");
                case "mcp_upgrade_required": throw new Exception("请先更新本机剪映 MCP 连接器。");
                case "native_bridge_unavailable": throw new Exception("暂时无法连接剪映，请确认剪映已启动并刷新状态。");
                case "tool_page_switch_required": throw new Exception("当前剪映页面可能有未保存的内容，请手动处理后再打开草稿。");
                case "project_switch_required": throw new Exception("剪映要求切换草稿，请先保存当前工程并返回剪映首页。");
            }
            if (J.Get(data, "error") != null || J.Str(data, "status") == "failed" || J.Get(data, "userGuidance") != null) {
                string suffix = code.Length > 0 && code.Length <= 64 && code.All(c => char.IsLetterOrDigit(c) || c == '_') ? "（" + code + "）" : "";
                throw new Exception("剪映未完成请求，请检查客户端登录、授权和版本" + suffix + "。");
            }
        }

        async Task Projects(object p, Dictionary<string, object> result) {
            string query = J.Str(p, "query").Trim(), cursor = J.Str(p, "cursor");
            if (query.Length > 256 || cursor.Length > 128) throw new Exception("剪映搜索词或分页参数过长。");
            var args = J.Obj("kind", "editor", "pageSize", Math.Max(1, Math.Min(50, (int)J.Num(p, "pageSize", 20))));
            if (query.Length > 0) args["query"] = query;
            if (cursor.Length > 0) args["cursor"] = cursor;
            var data = await Tool("list_projects", args);
            Check(data);
            if (J.Get(data, "projects") == null) throw new Exception("未取得剪映草稿列表，请刷新。");
            var rows = J.Arr(J.Get(data, "projects")).Select(item => J.Obj("id", J.Str(item, "project_id"),
                "name", J.Str(item, "draft_name"), "updatedAt", (long)J.Num(item, "updated_at_ms"))).ToArray();
            result["projects"] = rows;
            result["totalMatched"] = (int)J.Num(data, "totalMatched", rows.Length);
            result["nextCursor"] = J.Str(data, "nextCursor");
            result["hasMore"] = J.Bool(data, "hasMore") && J.Str(data, "nextCursor").Length > 0;
        }

        async Task<object> State(bool allowLoading = false) {
            var value = await Tool("get_jianying_state", J.Obj("kind", "editor"));
            if (allowLoading && J.Str(value, "code") == "native_bridge_unavailable") return null;
            Check(value);
            if (J.Get(value, "ready") == null) throw new Exception("剪映未返回工程状态，请稍后刷新。");
            return value;
        }

        static void CopyState(object data, Dictionary<string, object> result) {
            foreach (var key in new[] { "projectId", "projectName", "timelineId", "timelineName" }) result[key] = J.Str(data, key);
            result["ready"] = J.Bool(data, "ready");
            result["agentReady"] = J.Bool(data, "agentReady");
            result["durationUs"] = (long)J.Num(J.Get(data, "preview"), "durationUs");
        }

        async Task Subtitles(object request, Dictionary<string, object> result) {
            var state = await State();
            if (!J.Bool(state, "ready") || !string.Equals(J.Str(request, "projectId"), J.Str(state, "projectId"), StringComparison.OrdinalIgnoreCase))
                throw new Exception("当前草稿已变更，请重新读取工程。");
            CopyState(state, result);
            string index = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                @"JianyingPro\User Data\Projects\com.lveditor.draft\root_meta_info.json");
            result["srt"] = ReadLocalSubtitles(index, J.Str(result, "projectId"), J.Str(result, "timelineId"), (long)result["durationUs"]);
            var after = await State();
            if (!J.Bool(after, "ready") || J.Str(after, "projectId") != J.Str(state, "projectId") ||
                J.Str(after, "timelineId") != J.Str(state, "timelineId") ||
                J.Num(J.Get(after, "preview"), "durationUs") != J.Num(result, "durationUs"))
                throw new Exception("读取期间工程或时间线已变更，请重新读取。");
        }

        // The caller never supplies a local path. Only read saved, plain JSON for the active timeline.
        static object SavedJson(string path) {
            var file = new FileInfo(path);
            if (!file.Exists || file.Length > 32 * 1024 * 1024 || (file.Attributes & FileAttributes.ReparsePoint) != 0) return null;
            string text = File.ReadAllText(path, Encoding.UTF8).TrimStart();
            if (!text.StartsWith("{", StringComparison.Ordinal)) return null;
            return J.Decode(text);
        }

        internal static string ReadLocalSubtitles(string index, string project, string timeline, long durationUs) {
            const string fallback = "请保存当前草稿后重试，或导入对应的 SRT 字幕。";
            try {
                var hits = J.Arr(J.Get(SavedJson(index), "all_draft_store"))
                    .Where(d => string.Equals(project, J.Str(d, "draft_id"), StringComparison.OrdinalIgnoreCase) &&
                        J.Num(d, "tm_draft_removed") <= 0).ToArray();
                if (string.IsNullOrWhiteSpace(project) || hits.Length != 1)
                    throw new InvalidDataException("无法在本机定位唯一草稿。");
                string folder = J.Str(hits[0], "draft_fold_path").Replace('/', '\\');
                if (folder.Length < 4 || folder[1] != ':' || folder[2] != '\\' || !char.IsLetter(folder[0]) ||
                    !Directory.Exists(folder) || (File.GetAttributes(folder) & FileAttributes.ReparsePoint) != 0)
                    throw new InvalidDataException("本机草稿目录不可用。");
                string path = Path.Combine(folder, "draft_content.json");
                string timelines = Path.Combine(folder, "Timelines");
                if (Directory.Exists(timelines)) {
                    if ((File.GetAttributes(timelines) & FileAttributes.ReparsePoint) != 0)
                        throw new InvalidDataException("无法核对草稿时间线。");
                    var match = Directory.GetDirectories(timelines).FirstOrDefault(d =>
                        string.Equals(Path.GetFileName(d), timeline, StringComparison.OrdinalIgnoreCase));
                    if (match != null) {
                        if ((File.GetAttributes(match) & FileAttributes.ReparsePoint) != 0)
                            throw new InvalidDataException("时间线目录不可用。");
                        path = Path.Combine(match, "draft_content.json");
                    } else if (string.IsNullOrEmpty(timeline) && Directory.GetDirectories(timelines).Length > 1)
                        throw new InvalidDataException("请确认当前时间线。");
                }
                var draft = SavedJson(path);
                if (draft == null) throw new InvalidDataException("草稿没有可直接读取的字幕数据。");
                if (!string.IsNullOrEmpty(timeline) && !string.Equals(timeline, J.Str(draft, "id"), StringComparison.OrdinalIgnoreCase) &&
                    !string.Equals(timeline, Path.GetFileName(Path.GetDirectoryName(path)), StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("当前时间线与已保存草稿不一致。");
                double savedDuration = J.Num(draft, "duration");
                if (savedDuration > 0 && durationUs > 0 && Math.Abs(savedDuration - durationUs) > 250000)
                    throw new InvalidDataException("已保存的时长与当前工程不一致。");
                var materials = new Dictionary<string, string>();
                foreach (var mat in J.Arr(J.Get(J.Get(draft, "materials"), "texts"))) {
                    string id = J.Str(mat, "id"), recognition = J.Str(mat, "recognize_text");
                    if (id.Length == 0 || (J.Str(mat, "type") != "subtitle" && string.IsNullOrWhiteSpace(recognition))) continue;
                    object content = J.Get(mat, "content");
                    if (content is string && ((string)content).TrimStart().StartsWith("{")) {
                        try { content = J.Decode((string)content); }
                        catch (ArgumentException) { content = null; }
                    }
                    string text = content as string ?? J.Str(content, "text");
                    if (string.IsNullOrWhiteSpace(text)) text = recognition;
                    if (!string.IsNullOrWhiteSpace(text)) materials[id] = text.Replace('\r', ' ').Replace('\n', ' ').Trim();
                }
                var lines = new List<Tuple<long,long,string>>();
                foreach (var track in J.Arr(J.Get(draft, "tracks"))) {
                    if (J.Str(track, "type") != "text") continue;
                    foreach (var part in J.Arr(J.Get(track, "segments"))) {
                        string text;
                        if (!materials.TryGetValue(J.Str(part, "material_id"), out text)) continue;
                        var range = J.Get(part, "target_timerange");
                        long from = (long)J.Num(range, "start", -1), length = (long)J.Num(range, "duration", -1);
                        if (from < 0 || length < 1000 || from > 86400000000L || length > 86400000000L ||
                            (durationUs > 0 && from + length > durationUs + 250000)) continue;
                        lines.Add(Tuple.Create(from, from + length, text));
                    }
                }
                if (lines.Count == 0) throw new InvalidDataException("未找到带时间码的字幕轨。");
                var srt = new StringBuilder();
                int count = 0;
                foreach (var line in lines.Distinct().OrderBy(s => s.Item1)) {
                    srt.AppendLine((++count).ToString()).Append(SrtTime(line.Item1)).Append(" --> ")
                        .AppendLine(SrtTime(line.Item2)).AppendLine(line.Item3).AppendLine();
                    if (srt.Length > 2 * 1024 * 1024) throw new InvalidDataException("字幕数据过大。");
                }
                return srt.ToString();
            } catch (InvalidDataException e) {
                throw new InvalidOperationException(e.Message + fallback);
            } catch (Exception e) {
                throw new InvalidOperationException("无法读取本机草稿。" + fallback, e);
            }
        }

        static string SrtTime(long us) {
            long ms = us / 1000;
            return string.Format(System.Globalization.CultureInfo.InvariantCulture, "{0:D2}:{1:D2}:{2:D2},{3:D3}",
                ms / 3600000, ms / 60000 % 60, ms / 1000 % 60, ms % 1000);
        }

        async Task Open(object p, Dictionary<string, object> result) {
            string id = J.Str(p, "projectId").Trim(), ticket = J.Str(p, "confirmationId");
            if (id.Length == 0 || id.Length > 256) throw new Exception("请选择要打开的剪映草稿。");
            object args = J.Obj("kind", "editor", "projectId", id);
            if (ticket.Length > 0) {
                if (ticket != confirmationId || expires <= DateTime.UtcNow || id != J.Str(resumeArgs, "projectId"))
                    throw new Exception("切换确认已失效，请重新选择草稿。");
                args = resumeArgs;
            }
            confirmationId = null;
            resumeArgs = null;
            object data = await Tool("open_project", args);
            if (J.Str(data, "code") == "project_switch_required") {
                var resume = J.Get(data, "resumeAction");
                var next = J.Get(resume, "arguments");
                if (J.Str(resume, "tool") == "open_project" && J.Str(next, "projectId") == id &&
                    J.Str(next, "kind") == "editor" && J.Bool(next, "confirmed") && J.Str(next, "switchFromProjectId").Length > 0) {
                    confirmationId = Guid.NewGuid().ToString("N");
                    resumeArgs = next;
                    expires = DateTime.UtcNow.AddMinutes(2);
                    result["needsConfirmation"] = true;
                    result["confirmationId"] = confirmationId;
                    result["message"] = "剪映将按保存流程关闭当前草稿并打开所选工程，确认切换吗？";
                    return;
                }
            }
            // The native bridge can briefly disappear while the editor loads. Never resend open_project.
            if (J.Str(data, "code") != "native_bridge_unavailable") Check(data);
            var elapsed = Stopwatch.StartNew();
            do {
                object state = await State(true);
                if (state != null && J.Bool(state, "ready") && string.Equals(J.Str(state, "projectId"), id, StringComparison.OrdinalIgnoreCase)) {
                    CopyState(state, result);
                    return;
                }
                await Task.Delay(600);
            } while (elapsed.ElapsedMilliseconds < 6000);
            throw new Exception("尚未确认目标草稿已打开，请在剪映中核对。");
        }

        void Close() {
            lock (gate) {
                var old = process;
                if (old == null) return;
                process = null;
                confirmationId = null;
                resumeArgs = null;
                try { if (input != null) input.Dispose(); } catch { }
                input = null;
                try { if (!old.WaitForExit(1500)) old.Kill(); } catch { }
                old.Dispose();
            }
        }
        public void Dispose() { lock (gate) { disposed = true; Close(); } }
    }
}

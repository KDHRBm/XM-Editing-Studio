using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;

internal sealed partial class JianYingEngine
{
    private sealed class SubtitleReplacement
    {
        private readonly string source, target;
        private readonly bool protectEnglish;

        internal SubtitleReplacement(string source, string target, bool protectEnglish)
        {
            if (string.IsNullOrWhiteSpace(source) || string.IsNullOrEmpty(target) || source == target ||
                source.Length > 100 || target.Length > 100 ||
                source.Any(char.IsControl) || target.Any(char.IsControl))
                throw new InvalidOperationException("请输入不同的查找词和替换词，每项最多 100 字，不能包含换行。");
            this.source = source;
            this.target = target;
            this.protectEnglish = protectEnglish;
        }

        private static bool IsEnglishWordCharacter(char c)
        {
            return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
                (c >= '0' && c <= '9') || c == '_';
        }

        internal TextChange Rewrite(string text)
        {
            var positions = new List<int>();
            for (int next = 0; next <= text.Length - source.Length;)
            {
                int index = text.IndexOf(source, next, StringComparison.Ordinal);
                if (index < 0) break;
                int end = index + source.Length;
                bool insideEnglish = protectEnglish &&
                    ((index > 0 && IsEnglishWordCharacter(source[0]) && IsEnglishWordCharacter(text[index - 1])) ||
                     (end < text.Length && IsEnglishWordCharacter(source[source.Length - 1]) && IsEnglishWordCharacter(text[end])));
                if (!insideEnglish) positions.Add(index);
                next = insideEnglish ? index + 1 : end;
            }
            if (positions.Count == 0) return null;

            var result = new StringBuilder(text.Length);
            int last = 0;
            foreach (int index in positions)
            {
                result.Append(text, last, index - last).Append(target);
                last = index + source.Length;
            }
            result.Append(text, last, text.Length - last);
            return new TextChange(result.ToString(), positions, source.Length, target.Length);
        }

        internal string Description { get { return "「" + source + "」 → 「" + target + "」"; } }
    }

    private sealed class TextChange
    {
        internal readonly string Text;
        private readonly List<int> matches;
        private readonly int sourceLength, targetLength;

        internal TextChange(string text, List<int> matches, int sourceLength, int targetLength)
        {
            Text = text;
            this.matches = matches;
            this.sourceLength = sourceLength;
            this.targetLength = targetLength;
        }

        internal int Map(int position)
        {
            if (sourceLength == targetLength) return position;
            int index = matches.BinarySearch(position);
            if (index < 0) index = ~index - 1;
            if (index < 0) return position;
            int start = matches[index], inside = position - start;
            int shift = index * (targetLength - sourceLength);
            int mapped = inside < sourceLength
                ? start + shift + inside * targetLength / sourceLength
                : position + shift + targetLength - sourceLength;
            return mapped > 0 && mapped < Text.Length && char.IsSurrogatePair(Text[mapped - 1], Text[mapped])
                ? mapped - 1 : mapped;
        }
    }

    private string ReplaceSubtitleContent(IDictionary material, string key, SubtitleReplacement rule,
        List<string> originalTexts, List<string> samples, bool hasKeywords)
    {
        if (!material.Contains(key)) return null;
        string raw = material[key] as string;
        IDictionary content = material[key] as IDictionary;
        bool serialized = key != "recognize_text" && raw != null && raw.TrimStart().StartsWith("{", StringComparison.Ordinal);
        if (serialized)
        {
            try { content = _json.DeserializeObject(raw) as IDictionary; }
            catch (ArgumentException) { throw new InvalidOperationException("字幕富文本无法读取"); }
        }
        IDictionary container = content ?? material;
        string textKey = content != null ? "text" : key;
        string original = container[textKey] as string;
        if (original == null || (serialized && content == null))
            throw new InvalidOperationException("字幕富文本结构不受支持");

        originalTexts.Add(original);
        TextChange changed = rule.Rewrite(original);
        if (changed == null) return null;
        if (changed.Text.Length != original.Length)
        {
            if (hasKeywords) throw new InvalidOperationException("存在关键词特效，无法安全改变文本长度");
            if (content != null && content.Contains("styles") && content["styles"] != null)
                RemapSubtitleStyles(content["styles"] as IList, original.Length, changed);
        }
        container[textKey] = changed.Text;
        if (serialized) material[key] = _json.Serialize(content);
        if (samples.Count < 4)
        {
            string sample = ReplacementSample(original, changed.Text);
            if (!samples.Contains(sample)) samples.Add(sample);
        }
        return changed.Text;
    }

    private static string ReplacementSample(string before, string after)
    {
        return PreviewText(before) + " → " + PreviewText(after);
    }

    private static string PreviewText(string text)
    {
        text = text.Replace('\r', ' ').Replace('\n', ' ');
        return text.Length > 60 ? text.Substring(0, 60) + "…" : text;
    }

    private static void RemapSubtitleStyles(IList styles, int originalLength, TextChange change)
    {
        if (styles == null) throw new InvalidOperationException("字幕样式结构不受支持");
        foreach (object entry in styles)
        {
            var style = entry as IDictionary;
            var range = style == null ? null : style["range"] as IList;
            if (range == null || range.Count != 2 || !(range[0] is int) || !(range[1] is int))
                throw new InvalidOperationException("字幕样式范围无法读取");
            int start = (int)range[0], end = (int)range[1];
            if (start < 0 || end < start || end > originalLength)
                throw new InvalidOperationException("字幕样式范围超出文本");
            range[0] = change.Map(start);
            range[1] = change.Map(end);
        }
    }

    private static int[] LocateSubtitleWords(string text, string[] words)
    {
        var starts = new int[words.Length];
        int offset = 0;
        for (int n = 0; n < words.Length; n++)
        {
            string word = words[n];
            if (word.Length > 0)
            {
                while (offset < text.Length && char.IsWhiteSpace(text[offset]) &&
                    (offset + word.Length > text.Length || string.CompareOrdinal(text, offset, word, 0, word.Length) != 0))
                    offset++;
                if (offset + word.Length > text.Length || string.CompareOrdinal(text, offset, word, 0, word.Length) != 0)
                    return null;
            }
            starts[n] = offset;
            offset += word.Length;
        }
        while (offset < text.Length && char.IsWhiteSpace(text[offset])) offset++;
        return offset == text.Length ? starts : null;
    }

    private static void ReplaceSubtitleWords(object value, SubtitleReplacement rule, List<string> originalTexts)
    {
        var dict = value as IDictionary;
        if (dict != null && dict["text"] is string)
        {
            var changed = rule.Rewrite((string)dict["text"]);
            if (changed != null) dict["text"] = changed.Text;
            return;
        }
        var texts = dict != null ? dict["text"] as IList : value as IList;
        if (texts == null || texts.Count == 0) return;
        var words = new string[texts.Count];
        for (int n = 0; n < texts.Count; n++)
        {
            var entry = dict == null ? texts[n] as IDictionary : null;
            words[n] = (entry == null ? texts[n] : entry["text"]) as string;
            if (words[n] == null) throw new InvalidOperationException("逐字字幕结构不受支持");
        }

        string full = null;
        int[] starts = null;
        foreach (string original in originalTexts)
        {
            starts = LocateSubtitleWords(original, words);
            if (starts != null) { full = original; break; }
        }
        if (starts == null)
        {
            if (words.All(word => rule.Rewrite(word) == null)) return;
            throw new InvalidOperationException("逐字字幕与台词无法对齐");
        }
        var change = rule.Rewrite(full);
        if (change == null) return;
        for (int n = 0; n < words.Length; n++)
        {
            int start = change.Map(starts[n]), end = change.Map(starts[n] + words[n].Length);
            string word = change.Text.Substring(start, end - start);
            var entry = dict == null ? texts[n] as IDictionary : null;
            if (entry == null) texts[n] = word;
            else entry["text"] = word;
        }
    }

    private int ReplaceSubtitleText(IDictionary draft, SubtitleReplacement rule, List<string> samples)
    {
        var activeIds = new HashSet<string>(StringComparer.Ordinal);
        foreach (var track in GetSubtitleTracks(draft))
            foreach (object item in (IList)track["segments"])
            {
                var segment = item as IDictionary;
                if (segment != null && segment.Contains("material_id")) activeIds.Add(Convert.ToString(segment["material_id"]));
            }

        int count = 0;
        foreach (var pair in GetSubtitleMaterials(draft))
        {
            if (!activeIds.Contains(pair.Key)) continue;
            var material = pair.Value;
            var originalTexts = new List<string>();
            var keywords = material["subtitle_keywords"] as ICollection;
            bool hasKeywords = keywords != null && keywords.Count > 0;
            bool changed = false;
            foreach (string key in new[] { "content", "base_content", "recognize_text" })
                if (material[key] != null) changed |= ReplaceSubtitleContent(material, key, rule, originalTexts, samples, hasKeywords) != null;
            if (!changed) continue;
            foreach (string key in new[] { "words", "current_words" })
                ReplaceSubtitleWords(material[key], rule, originalTexts);
            count++;
        }
        return count;
    }

    private static string[] ReplacementDraftFiles(string directory)
    {
        RequireRealPath(directory);
        string timelines = Path.Combine(directory, "Timelines");
        if (Directory.Exists(timelines))
        {
            RequireRealPath(timelines);
            foreach (string timeline in Directory.GetDirectories(timelines)) RequireRealPath(timeline);
        }
        return SubtitleJsonPaths(directory).Where(File.Exists).ToArray();
    }

    private void RunSubtitleReplacementPreview(string root, SubtitleReplacement rule, int generation)
    {
        var updates = new List<Tuple<string, IDictionary>>();
        var originals = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var projects = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase);
        var skipped = new List<string>();
        var samples = new List<string>();
        int records = 0;

        foreach (string directory in PunctuationDraftDirectories(root))
        {
            CheckInterrupted(generation);
            var localUpdates = new List<Tuple<string, IDictionary>>();
            var localOriginals = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            var localSamples = new List<string>();
            int localRecords = 0;
            try
            {
                var files = ReplacementDraftFiles(directory);
                foreach (string file in files)
                {
                    CheckInterrupted(generation);
                    RequireRealPath(file);
                    string hash = Sha256(file);
                    IDictionary data;
                    try { data = _json.DeserializeObject(File.ReadAllText(file, Encoding.UTF8)) as IDictionary; }
                    catch (ArgumentException) { data = null; }
                    if (data == null || !data.Contains("tracks") || !data.Contains("materials"))
                        throw new InvalidOperationException("草稿无法直接读取");
                    if (Sha256(file) != hash) throw new InvalidOperationException("检查期间草稿已变化");
                    localOriginals.Add(file, hash);
                    int changed = ReplaceSubtitleText(data, rule, localSamples);
                    if (changed > 0) { localUpdates.Add(Tuple.Create(file, data)); localRecords += changed; }
                }
                if (localUpdates.Count == 0) continue;
                projects.Add(directory, files);
                updates.AddRange(localUpdates);
                foreach (var pair in localOriginals) originals.Add(pair.Key, pair.Value);
                foreach (var sample in localSamples.Where(sample => !samples.Contains(sample)).Take(4 - samples.Count)) samples.Add(sample);
                records += localRecords;
            }
            catch (OperationCanceledException) { throw; }
            catch (Exception error)
            {
                if (!(error is IOException || error is UnauthorizedAccessException || error is InvalidOperationException)) throw;
                string reason = error is InvalidOperationException ? error.Message : "无法读取草稿文件";
                string entry = Path.GetFileName(directory) + "（" + reason + "）";
                skipped.Add(entry);
                Log("字幕替换跳过 " + entry);
            }
        }

        CheckInterrupted(generation);
        string ignored = skipped.Count == 0 ? "" : "\n跳过 " + skipped.Count + " 个草稿。" + string.Join("、", skipped.Take(4));
        if (updates.Count == 0)
        {
            ShowNotice("字幕替换预览", "没有可替换的字幕。" + ignored);
            return;
        }

        string names = string.Join("、", projects.Keys.Take(8).Select(Path.GetFileName));
        if (projects.Count > 8) names += " 等";
        string message = rule.Description + "\n" + projects.Count + " 个草稿、" + records +
            " 条字幕记录（含时间线副本）\n" + names + "\n\n" + string.Join("\n", samples) + ignored +
            "\n\n请保存并退出剪映后确认。替换前自动备份草稿。";
        AskYesNo("确认批量替换字幕", message, () => BeginOperation(next =>
        {
            RequirePunctuationIdle();
            foreach (var project in projects)
            {
                CheckInterrupted(next);
                if (!project.Value.SequenceEqual(ReplacementDraftFiles(project.Key), StringComparer.OrdinalIgnoreCase))
                    throw new InvalidOperationException("草稿时间线已变化，请重新预览。");
            }
            foreach (var pair in originals)
            {
                CheckInterrupted(next);
                RequireRealPath(pair.Key);
                if (Sha256(pair.Key) != pair.Value) throw new InvalidOperationException("草稿已变化，请重新预览。");
            }
            foreach (var item in updates) _encryptedDrafts.Remove(item.Item1);
            SaveSubtitleJsonsChecked(updates, next, originals, RequirePunctuationIdle, "subtitle_replace");
            Log("字幕替换完成，已备份 " + updates.Count + " 个文件。");
            ShowNotice("字幕替换完成", "已修改 " + projects.Count + " 个草稿的 " + records + " 条字幕记录。" + ignored);
        }));
    }
}

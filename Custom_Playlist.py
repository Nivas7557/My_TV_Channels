import os
import re
import sys

# Support both urllib.request (built-in standard library) and requests
try:
    import requests
    HAS_REQUESTS = True
except ImportError:
    HAS_REQUESTS = False

import urllib.request

INPUT_DEFAULT_FILES = ["Channels.txt", "Channels.csv", "channels.txt", "channels.csv"]
OUTPUT_FILE = "Custom_Playlist.m3u"

DEFAULT_SOURCES = [
    "https://iptv-org.github.io/iptv/languages/tel.m3u",
    "https://iptv-org.github.io/iptv/countries/in.m3u",
    "https://iptv-org.github.io/iptv/categories/sports.m3u",
    "https://iptv-org.github.io/iptv/index.m3u"
]

USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"

def find_input_file():
    """Detects input file from CLI argument or standard names (Channels.txt or Channels.csv)."""
    if len(sys.argv) > 1 and os.path.exists(sys.argv[1]):
        return sys.argv[1]
    for fn in INPUT_DEFAULT_FILES:
        if os.path.exists(fn):
            return fn
    return "Channels.txt"

def normalize_tokens(text):
    """Normalizes string into searchable tokens, separating numbers and letters, stripping quality noise."""
    if not text:
        return []
    s = text.lower()
    # Remove parentheses and quality tags from token list
    s = re.sub(r'\(.*?\)', ' ', s)
    s = re.sub(r'\b(hd|sd|fhd|uhd|4k|1080p|720p|576p|480p|360p)\b', ' ', s)
    # Separate numbers from adjacent letters (e.g. 1hd -> 1 hd)
    s = re.sub(r'([0-9]+)', r' \1 ', s)
    # Replace symbols with space
    s = re.sub(r'[^a-z0-9]+', ' ', s)
    tokens = [t for t in s.split() if t]
    return tokens

def detect_quality(text):
    """Detects stream resolution tier and score."""
    s = (text or "").lower()
    if "1080" in s or "fhd" in s or "uhd" in s or "4k" in s:
        return "1080p FHD", 100
    if "720" in s or "hd" in s:
        return "720p HD", 80
    if "576" in s or "sd" in s or "480" in s:
        return "576p SD", 60
    if "360" in s or "240" in s:
        return "360p SD", 40
    return "Auto / Live", 50

def parse_input_file(file_path):
    """
    Parses Channels.txt or Channels.csv:
    - Extracts [SOURCES] section (or CSV SOURCE rows) with 1, 2, 3 or more M3U links.
    - Extracts channel categories and channel names (supports TXT groups and CSV Group,Channel columns).
    - No manual stream links required!
    """
    if not os.path.exists(file_path):
        print(f"[Error] File '{file_path}' not found!")
        return DEFAULT_SOURCES, []

    sources = []
    groups = []
    current_group = "General"
    is_source_section = False

    with open(file_path, "r", encoding="utf-8") as f:
        for raw_line in f:
            line = raw_line.strip()
            if not line or line.startswith("#") or line.startswith("//"):
                continue

            # Detect section header in bracket format: [SOURCES] or [Sports Channels]
            if line.startswith("[") and "]" in line:
                close_idx = line.index("]")
                header_name = line[1:close_idx].strip()
                if header_name.upper() in ["SOURCES", "SOURCE", "LINKS", "PLAYLISTS"]:
                    is_source_section = True
                else:
                    is_source_section = False
                    current_group = header_name
                continue

            # Support CSV comma-separated lines (e.g. "SOURCE,https://..." or "Group,Channel Name")
            if "," in line and not line.startswith("http://") and not line.startswith("https://"):
                parts = [p.strip().strip('"').strip("'") for p in line.split(",") if p.strip()]
                if not parts:
                    continue
                first_col = parts[0].upper()
                # Check for CSV Header
                if first_col in ["GROUP", "CATEGORY", "SECTION"] and len(parts) > 1 and parts[1].upper() in ["CHANNEL", "CHANNEL NAME", "NAME"]:
                    continue
                # Check for CSV Source row
                if first_col in ["SOURCE", "SOURCES", "LINK", "URL"]:
                    if len(parts) > 1 and (parts[1].startswith("http://") or parts[1].startswith("https://")):
                        sources.append(parts[1])
                    continue
                # If 2 columns: Column 0 = Group, Column 1 = Channel Name
                if len(parts) >= 2:
                    current_group = parts[0]
                    channel_raw = parts[1]
                else:
                    channel_raw = parts[0]
            else:
                channel_raw = line

            if is_source_section or channel_raw.startswith("http://") or channel_raw.startswith("https://"):
                # Add upstream source URL
                if channel_raw.startswith("http://") or channel_raw.startswith("https://"):
                    if channel_raw not in sources:
                        sources.append(channel_raw)
            else:
                # Target channel entry
                lower_raw = channel_raw.lower()
                is_telugu = "telugu" in lower_raw or "telugu" in current_group.lower()
                is_india = "india" in lower_raw or "(india)" in lower_raw

                tokens = normalize_tokens(channel_raw)
                if tokens:
                    display_name = re.sub(r'\(.*?\)', '', channel_raw).strip()
                    groups.append({
                        "raw_name": channel_raw,
                        "display_name": display_name,
                        "group": current_group,
                        "tokens": tokens,
                        "is_telugu": is_telugu,
                        "is_india": is_india
                    })

    if not sources:
        sources = DEFAULT_SOURCES

    return sources, groups

def fetch_m3u_text(url):
    """Fetches M3U content over HTTP(S) using requests or urllib."""
    print(f" -> Fetching source: {url}")
    try:
        if HAS_REQUESTS:
            headers = {"User-Agent": USER_AGENT}
            resp = requests.get(url, headers=headers, timeout=20)
            resp.raise_for_status()
            return resp.text
        else:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=20) as resp:
                return resp.read().decode('utf-8', errors='ignore')
    except Exception as err:
        print(f"    [Warning] Failed to fetch {url}: {err}")
        return ""

def generate_custom_playlist():
    input_file = find_input_file()
    print(f"=== Starting Custom Playlist Generator ===")
    print(f"Reading target definitions from: {input_file}")
    sources, targets = parse_input_file(input_file)
    print(f"Found {len(sources)} upstream source(s):")
    for s in sources:
        print(f"  • {s}")
    print(f"Found {len(targets)} target channel rules.")

    if not targets:
        print("[Error] No target channels defined in input file. Exiting.")
        return

    # Ingest and pool all streams from all sources
    stream_pool = []
    seen_urls = set()

    for src_url in sources:
        text = fetch_m3u_text(src_url)
        if not text:
            continue

        is_tel_source = "tel.m3u" in src_url.lower()
        is_in_source = "in.m3u" in src_url.lower()

        current_extinf = None
        source_count = 0

        for raw_line in text.splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#EXTM3U"):
                continue

            if line.startswith("#EXTINF:"):
                current_extinf = line
            elif not line.startswith("#") and current_extinf:
                url = line
                if url not in seen_urls:
                    seen_urls.add(url)
                    last_comma = current_extinf.rfind(",")
                    title = current_extinf[last_comma + 1:].strip() if last_comma != -1 else ""

                    tvg_id_m = re.search(r'tvg-id="([^"]+)"', current_extinf)
                    tvg_name_m = re.search(r'tvg-name="([^"]+)"', current_extinf)
                    tvg_logo_m = re.search(r'tvg-logo="([^"]+)"', current_extinf)
                    tvg_lang_m = re.search(r'tvg-language="([^"]+)"', current_extinf)
                    tvg_country_m = re.search(r'tvg-country="([^"]+)"', current_extinf)

                    tvg_id = tvg_id_m.group(1) if tvg_id_m else ""
                    tvg_name = tvg_name_m.group(1) if tvg_name_m else ""
                    tvg_logo = tvg_logo_m.group(1) if tvg_logo_m else ""
                    tvg_lang = tvg_lang_m.group(1) if tvg_lang_m else ("telugu" if is_tel_source else "")
                    tvg_country = tvg_country_m.group(1) if tvg_country_m else ("in" if is_in_source else "")

                    full_text = f"{title} {tvg_name} {tvg_id} {tvg_lang} {tvg_country}".lower()
                    if is_tel_source:
                        full_text += " telugu tel"
                    if is_in_source:
                        full_text += " in india .in"

                    tokens = normalize_tokens(f"{title} {tvg_name}")
                    quality_label, quality_score = detect_quality(title)

                    stream_pool.append({
                        "url": url,
                        "title": title,
                        "tvg_id": tvg_id,
                        "tvg_name": tvg_name,
                        "tvg_logo": tvg_logo,
                        "full_text": full_text,
                        "tokens": tokens,
                        "quality_label": quality_label,
                        "quality_score": quality_score
                    })
                    source_count += 1
                current_extinf = None

        print(f"    Ingested {source_count} unique streams from source.")

    print(f"\nTotal unified stream pool: {len(stream_pool)} candidate streams.")
    print("Matching channels and filtering duplicates...")

    # Grouping matching channels & deduplication
    matched_channels = {}
    ch_counter = 1

    for target in targets:
        for stream in stream_pool:
            # Rule 1: All core tokens must be present in candidate tokens or full text
            matches_tokens = all(t in stream["tokens"] or t in stream["full_text"] for t in target["tokens"])
            if not matches_tokens:
                continue

            # Rule 2: Language matching
            if target["is_telugu"]:
                has_telugu = "telugu" in stream["full_text"] or "tel" in stream["full_text"]
                if not has_telugu:
                    continue

            # Rule 3: Country matching (for non-Telugu India targets)
            if target["is_india"] and not target["is_telugu"]:
                has_india = "india" in stream["full_text"] or ".in@" in stream["full_text"] or ".in" in stream["tvg_id"].lower()
                if not has_india:
                    continue

            canon_key = f"{target['group']}_{'_'.join(target['tokens'])}".lower()

            if canon_key not in matched_channels:
                matched_channels[canon_key] = {
                    "id": f"ch_{ch_counter}",
                    "name": target["display_name"],
                    "group": target["group"],
                    "logo": stream["tvg_logo"],
                    "streams": []
                }
                ch_counter += 1

            chan = matched_channels[canon_key]
            if not chan["logo"] and stream["tvg_logo"]:
                chan["logo"] = stream["tvg_logo"]

            # Deduplicate by URL and distinct quality tier (at most one best stream per tier)
            url_already_added = any(s["url"] == stream["url"] for s in chan["streams"])
            if not url_already_added:
                existing_tier = next((s for s in chan["streams"] if s["quality_label"] == stream["quality_label"]), None)
                if not existing_tier:
                    chan["streams"].append({
                        "url": stream["url"],
                        "quality_label": stream["quality_label"],
                        "quality_score": stream["quality_score"]
                    })
                elif stream["quality_score"] > existing_tier["quality_score"]:
                    existing_tier["url"] = stream["url"]
                    existing_tier["quality_score"] = stream["quality_score"]

    print(f"Matched {len(matched_channels)} unique channels without duplicates.")

    # Build final clean M3U
    m3u_output = ["#EXTM3U"]
    chno = 10

    for canon_key, chan in matched_channels.items():
        # Sort streams by quality (1080p > 720p > 576p)
        chan["streams"].sort(key=lambda x: x["quality_score"], reverse=True)
        primary_stream = chan["streams"][0]

        variants_tag = " | ".join(s["quality_label"] for s in chan["streams"])
        extinf_line = f'#EXTINF:-1 group-title="{chan["group"]}" tvg-chno="{chno}" tvg-logo="{chan["logo"]}" tvg-name="{chan["name"]}" quality-variants="{variants_tag}",{chan["name"]} ({primary_stream["quality_label"]})'
        
        m3u_output.append(extinf_line)
        m3u_output.append(primary_stream["url"])
        chno += 10

    # Write output M3U
    with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
        f.write("\n".join(m3u_output) + "\n")

    print(f"\n[Success] Playlist generated: '{OUTPUT_FILE}' with {len(matched_channels)} channels!")
    print(f"Sample channels included:")
    for i, (k, c) in enumerate(list(matched_channels.items())[:8], start=1):
        variants = ", ".join(s["quality_label"] for s in c["streams"])
        print(f"  {i}. {c['name']} [{c['group']}] -> Feeds: {variants}")

if __name__ == "__main__":
    generate_custom_playlist()

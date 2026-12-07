"""CatMeows（Ludovico ほか, CC BY 4.0）をダウンロードし、アプリで読み込みやすい形にまとめる。
出力: data/catmeows.bin（16kHz・モノラル・int16 を連結）と data/catmeows.json（各音声の位置と状況ラベル）
ファイル名の先頭1文字が状況: F=ごはん待ち, B=ブラッシング, I=知らない場所で独り
"""
import io, json, os, re, sys, zipfile
import numpy as np, soundfile as sf, requests
from math import gcd
from scipy.signal import resample_poly

RECORD = "https://zenodo.org/api/records/4008297"
SR = 16000
OUT = os.path.join(os.path.dirname(__file__), "..", "data")
PAT = re.compile(r"(?:^|/)([BFI])_([A-Z0-9]+)_[A-Z]{2}_[A-Z]{2}_[A-Z0-9]+_\d+\.wav$", re.I)


def fetch_zip():
    local = os.environ.get("LOCAL_ZIP")
    if local:
        return open(local, "rb").read()
    rec = requests.get(RECORD, timeout=60).json()
    files = rec.get("files", [])
    target = next(f for f in files if f["key"].lower() == "dataset.zip")
    url = target["links"].get("content") or target["links"]["self"]
    r = requests.get(url, timeout=300)
    r.raise_for_status()
    return r.content


def main():
    data = fetch_zip()
    z = zipfile.ZipFile(io.BytesIO(data))
    chunks, items, offset = [], [], 0
    for name in sorted(z.namelist()):
        m = PAT.search(name)
        if not m:
            continue
        audio, sr = sf.read(io.BytesIO(z.read(name)), dtype="float32", always_2d=True)
        audio = audio.mean(axis=1)
        if sr != SR:
            g = gcd(sr, SR)
            audio = resample_poly(audio, SR // g, sr // g).astype("float32")
        pcm = (np.clip(audio, -1, 1) * 32767).astype("<i2")
        chunks.append(pcm)
        items.append({"o": offset, "n": int(len(pcm)), "c": m.group(1).upper(), "cat": m.group(2)})
        offset += len(pcm)
    if not items:
        sys.exit("CatMeows の音声が見つかりませんでした")
    os.makedirs(OUT, exist_ok=True)
    np.concatenate(chunks).tofile(os.path.join(OUT, "catmeows.bin"))
    meta = {
        "sr": SR, "count": len(items), "items": items,
        "source": "CatMeows: A Publicly-Available Dataset of Cat Vocalizations (Ludovico, Ntalampiras, Presti, Cannas, Battini, Mattiello), https://doi.org/10.5281/zenodo.4008297",
        "license": "CC BY 4.0",
    }
    with open(os.path.join(OUT, "catmeows.json"), "w") as f:
        json.dump(meta, f, separators=(",", ":"))
    counts = {k: sum(1 for i in items if i["c"] == k) for k in "BFI"}
    print(f"{len(items)} 件を書き出しました: {counts}")


if __name__ == "__main__":
    main()

# -*- coding: utf-8 -*-
"""產生 sample_data/ 的示範資料。內容全為虛構，僅供介面展示與測試。"""
import csv, json, os, random, datetime as dt

random.seed(20260922)
BASE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "sample_data")
os.makedirs(os.path.join(BASE, "notes"), exist_ok=True)
ENC = "utf-8-sig"
TODAY = dt.date(2026, 9, 22)

def w(name, cols, rows):
    with open(os.path.join(BASE, name), "w", encoding=ENC, newline="") as fh:
        wr = csv.DictWriter(fh, fieldnames=cols)
        wr.writeheader()
        for r in rows:
            wr.writerow({c: r.get(c, "") for c in cols})

PATIENTS = [
    # name, dx, 入院天數, 主治, 治療師, 病房位置
    ("王О誠", "思覺失調症", 41, "陳彥廷", "林怡君", "3A-12"),
    ("李О琪", "雙相情緒障礙症（躁症發作）", 23, "黃淑芬", "林怡君", "3A-05"),
    ("張О男", "思覺失調症（慢性期）", 96, "陳彥廷", "吳柏叡", "3B-21"),
    ("陳О萍", "重鬱症合併自殺意念", 15, "蔡宗翰", "林怡君", "3A-08"),
    ("劉О賢", "酒精使用障礙症合併憂鬱", 33, "黃淑芬", "吳柏叡", "3B-14"),
    ("吳О雅", "思覺失調情感障礙症", 58, "蔡宗翰", "林怡君", "3A-17"),
    ("鄭О宏", "妄想症", 27, "陳彥廷", "吳柏叡", "3B-03"),
    ("周О惠", "強迫症合併社交畏懼", 12, "黃淑芬", "林怡君", "3A-19"),
    ("許О豪", "思覺失調症（首次發病）", 8, "蔡宗翰", "吳柏叡", "3B-09"),
    ("楊О美", "雙相情緒障礙症（鬱期）", 64, "陳彥廷", "林怡君", "3A-02"),
]

patients = []
for i, (name, dx, days, dr, ot, bed) in enumerate(PATIENTS, start=1):
    adm = TODAY - dt.timedelta(days=days)
    patients.append({
        "patient_id": f"P{i:04d}",
        "name": name,
        "batch_no": f"I{2500000 + i * 137:07d}",
        "bed_no": bed,
        "admission_date": adm.isoformat(),
        "attending": f"{dr} 醫師",
        "ot_therapist": f"{ot} 職能治療師",
        "status": "在院",
        "diagnosis": dx,
        "note": "",
    })

w("patients.csv",
  ["patient_id","name","batch_no","bed_no","admission_date","attending",
   "ot_therapist","status","diagnosis","note"], patients)
print("patients:", len(patients))

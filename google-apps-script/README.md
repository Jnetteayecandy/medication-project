# Sync Google Sheet → Supabase (Apps Script)

สคริปต์ `SyncToSupabase.gs` ใช้ซิงก์ข้อมูลจากชีต **ตารางระบบ PIL** เข้า Supabase
ตัวสคริปต์อยู่ในชีต และรันบนเซิร์ฟเวอร์ของ Google จึงทำงานได้ไม่ว่าจะเปิดชีตจากเครื่องไหน และไม่ต้องเปิดคอมพิวเตอร์ทิ้งไว้

## ทำอะไรบ้าง

| แท็บในชีต | ตารางใน Supabase | ใช้คอลัมน์ไหนระบุแถว |
|---|---|---|
| medical | medical | id |
| group | drug_groups | id |
| group_medical | group_medical | id |
| vocab | vocab | ATC_code + English_name + Drug_formulations_english (แท็บนี้ไม่มี id) |
| topic1 – topic7 | topic1 – topic7 | id |
| data_save | data_save | document_id |

- **แถวที่ยังไม่มีใน Supabase:** เพิ่มใหม่
- **แถวที่มีอยู่แล้วแต่ข้อมูลต่างจากชีต:** อัปเดต
- **แถวที่ข้อมูลเหมือนเดิม:** ไม่แตะ
- **ไม่ลบแถว** และ **ไม่แก้ schema** ของ Supabase
- รันซ้ำกี่ครั้งก็ได้ ไม่สร้างแถวซ้ำ
- **ไม่ซิงก์** แท็บ `auth` (มี hash รหัสผ่าน), `pil` และ `vocab_group` (ยังไม่มีตารางใน Supabase)
- คอลัมน์ในชีตที่ไม่มีในตาราง Supabase (เช่น "PILs Diclofenac potassium" ในแท็บ topic) จะถูกข้ามและบันทึกใน log
- แถวที่ผิด จะข้ามแถวนั้นแล้วซิงก์แถวอื่นต่อ เช่น:
  - id ว่างหรือไม่ใช่ตัวเลข
  - id ซ้ำ
  - JSON เสีย
  - ฐานข้อมูลไม่รับ
- ผลการซิงก์ทุกครั้งบันทึกในแท็บ **`sync_log`** ซึ่งสคริปต์สร้างให้อัตโนมัติ

## ติดตั้ง (ทำครั้งเดียว)

### 1. เตรียม Secret key ของ Supabase
1. เปิด **supabase.com** → โปรเจกต์ **medication-project**
2. ไปที่ **Project Settings** (ไอคอนเฟืองซ้ายล่าง) → **API Keys**
3. คัดลอก **Secret key** (ขึ้นต้นด้วย `sb_secret_…`) หรือ **service_role** key ในแท็บ Legacy
   - ⚠️ **ห้ามใช้ publishable key** (`sb_publishable_…`) เพราะเขียนข้อมูลไม่ได้
   - ⚠️ key นี้มีสิทธิ์เต็ม **อย่าแชร์ อย่าวางในแชท และอย่าใส่ลงในเซลล์ของชีต**
4. จด **Project URL** ไว้ด้วย: `https://bcehtpixbibbpmejsfyn.supabase.co`

### 2. วางสคริปต์ในชีต
1. เปิดชีต **ตารางระบบ PIL**
2. เมนู **Extensions (ส่วนขยาย) → Apps Script**
3. ในแท็บใหม่ที่เปิดขึ้น ลบโค้ดเดิมในไฟล์ `Code.gs` ออกให้หมด
4. คัดลอกโค้ดทั้งหมดจากไฟล์ `google-apps-script/SyncToSupabase.gs` แล้ววางลงไป
5. กด **💾 Save** (หรือ Cmd/Ctrl + S)
6. ตั้งชื่อโปรเจกต์ด้านบนเป็น `Sync to Supabase` (ไม่บังคับ)

### 3. เปิดเมนูและให้สิทธิ์
1. กลับไปที่แท็บชีต แล้ว **รีเฟรชหน้า**
2. รอสักครู่ จะมีเมนูใหม่ **Sync to Supabase** ที่แถบเมนูด้านบน
3. กด **Sync to Supabase → Set up Supabase connection**
4. ครั้งแรก Google จะถามสิทธิ์ ให้กด:
   **Continue → เลือกบัญชีของคุณ → Advanced → Go to Sync to Supabase (unsafe) → Allow**
   - คำว่า "unsafe" ขึ้นเพราะเป็นสคริปต์ที่เราเขียนเอง ไม่ได้ผ่านการตรวจของ Google ถือว่าปกติ
5. หลังให้สิทธิ์ ให้กด **Set up Supabase connection** อีกครั้ง
   - ช่องที่ 1: วาง **Project URL** แล้วกด OK
   - ช่องที่ 2: วาง **Secret key** แล้วกด OK
6. ถ้าขึ้น **"Connection OK"** แปลว่าเชื่อมต่อสำเร็จ
   - key จะเก็บใน **Script Properties** ของสคริปต์ ไม่อยู่ในโค้ดและไม่อยู่ในชีต

### 4. ลองดูก่อน (Dry run)
1. กด **Sync to Supabase → Preview changes (dry run)**
2. จะมีหน้าต่างสรุปแต่ละตาราง เช่น `topic1 -> topic1: would insert 5, would update 2, unchanged 120`
3. ขั้นนี้**ยังไม่มีการเขียนข้อมูลใดๆ**
4. ตรวจตัวเลขให้สมเหตุสมผล และดูรายละเอียดแถวที่ถูกข้ามในแท็บ **sync_log**

### 5. ซิงก์จริง
1. กด **Sync to Supabase → Sync now** → **OK**
2. ดูสรุปผลในหน้าต่าง และดูรายละเอียดในแท็บ **sync_log**

### 6. เปิดซิงก์อัตโนมัติทุก 1 ชั่วโมง
1. กด **Sync to Supabase → Turn on hourly sync**
2. ระบบจะซิงก์เองประมาณชั่วโมงละครั้ง แม้ปิดชีตหรือปิดคอมไปแล้ว
3. ถ้าต้องการปิด: **Sync to Supabase → Turn off hourly sync**
4. ดูหรือลบ trigger ได้ที่หน้า Apps Script → เมนูซ้าย **Triggers (นาฬิกาปลุก ⏰)**

## ⚠️ ควรรู้ก่อนซิงก์ครั้งแรก

1. **แท็บ `group` จะทับชื่อกลุ่มยาในตาราง `drug_groups`**
   - ชื่อในชีต (เช่น `NSAID`) อาจไม่ตรงกับชื่อที่แอปใช้อยู่ (เช่น `NSED (ยาแก้ปวดแก้อักเสบ)`)
   - ชื่อนี้ใช้ในตัวเลือกกลุ่มยาในหน้า editor และในสิทธิ์ของเภสัชกร (allowed categories)
   - ให้ดูผล dry run ของ `group -> drug_groups` ก่อน ถ้าไม่ต้องการให้ทับ ลบบรรทัด `{ sheet: 'group', ... }` ใน `SYNC_TABLES` ออก
2. **เซลล์ว่างในชีตจะทำให้ช่องนั้นใน Supabase ว่างด้วย** เพราะถือว่าชีตเป็นต้นฉบับ
3. **ลำดับเลข id อัตโนมัติ (แนะนำให้ทำหลังซิงก์ครั้งแรก):**
   - การซิงก์ใส่ id ตามที่อยู่ในชีต แต่ตัวนับ id อัตโนมัติของ Supabase จะไม่ขยับตาม
   - ถ้าเพิ่มข้อความใหม่จากหน้า Manage Data ในเว็บ อาจเจอ error "duplicate key"
   - แก้โดยรันคำสั่งด้านล่างใน **Supabase → SQL Editor** 1 ครั้ง (ไม่ได้แก้ schema แค่ขยับตัวนับ)
   - รันซ้ำได้ทุกเมื่อที่เจอ error นี้

```sql
DO $$
DECLARE t TEXT; seq TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['medical','drug_groups','group_medical','vocab',
                           'topic1','topic2','topic3','topic4','topic5','topic6','topic7'] LOOP
    -- skip tables that don't exist or have no id column
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = t AND column_name = 'id');
    seq := pg_get_serial_sequence('public.' || t, 'id');
    IF seq IS NOT NULL THEN
      EXECUTE format('SELECT setval(%L, COALESCE((SELECT MAX(id) FROM public.%I), 0) + 1, false)', seq, t);
    END IF;
  END LOOP;
END $$;
```

## แก้ปัญหา

| ข้อความ | สาเหตุ / วิธีแก้ |
|---|---|
| `Supabase connection is not set up` | ยังไม่ได้ทำขั้นที่ 3 |
| `Supabase refused the key` | key ผิด หรือใช้ publishable key → ทำ Set up Supabase connection ใหม่ด้วย Secret key |
| `Table "xxx" not found in Supabase` | ชื่อตารางใน `SYNC_TABLES` ไม่ตรงกับ Supabase |
| `Key column(s) missing` | หัวคอลัมน์ id (หรือคอลัมน์ที่ใช้ระบุแถว) ในชีตถูกเปลี่ยนชื่อหรือลบ |
| `row N skipped: ...` | แถวที่ N ในชีตมีข้อมูลผิดรูปแบบ แก้ในชีตแล้วซิงก์ใหม่ |
| `row N failed: HTTP 400 ...` | ฐานข้อมูลไม่รับแถวนั้น เช่น ช่องบังคับว่าง ดูข้อความต่อท้ายเพื่อรู้สาเหตุ |
| `Another sync is still running` | มีการซิงก์รอบก่อนยังไม่จบ รอสักครู่แล้วลองใหม่ |
| `Not run: time limit reached` | ข้อมูลเยอะจนเกิน 5 นาที ตารางที่เหลือจะซิงก์ในรอบถัดไป |

## แก้ไขรายการแท็บที่ซิงก์
แก้ได้ที่ตัวแปร `SYNC_TABLES` บนสุดของสคริปต์ แต่ละบรรทัดคือ `{ sheet: 'ชื่อแท็บ', table: 'ชื่อตาราง', key: ['คอลัมน์ที่ใช้ระบุแถว'] }`
แก้เสร็จแล้วกด Save ในหน้า Apps Script และถ้าแก้ไฟล์ในโปรเจกต์ด้วย อย่าลืม push ขึ้น GitHub ให้ทั้งสองที่ตรงกัน

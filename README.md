# OpenCode Auto Continue (Browser Extension)

OpenCode Web (`http://127.0.0.1:28894/`) এর জন্য Chrome/Edge extension। OpenCode **সত্যিই থেমে গেলে** (API-verified idle/terminal) এটি আপনার সেট করা কাস্টম মেসেজ অটো-সেন্ড করবে।

## কী কী সেট করা যাবে
- Per conversation (URL/session অনুযায়ী) আলাদা সেটিং
- Custom message
- On/Off (Start/Stop)
- Duration limit (মিনিট)
- Max send limit (কতবার মেসেজ যাবে)
- Sent counter, last sent time, status
- Ignore stop detection (fallback mode)

## Install (Chrome / Edge)
1. `chrome://extensions` (বা `edge://extensions`) খুলুন।
2. **Developer mode** অন করুন।
3. **Load unpacked** ক্লিক করুন।
4. এই ফোল্ডারটি সিলেক্ট করুন: `opencode-auto-continue-extension`
5. OpenCode Web পেজ রিফ্রেশ করুন: `http://127.0.0.1:28894/`

## ব্যবহার
1. ডান নিচে **Auto Continue** প্যানেল দেখবেন।
2. Message লিখুন।
3. `Max sends` এবং `Duration (min)` দিন।
4. **Start** চাপুন।
5. OpenCode কাজ শেষ করে থামলে (idle হলে) নির্ধারিত মেসেজ নিজে যাবে।
6. বন্ধ করতে **Stop** দিন। কাউন্টার reset করতে **Reset** দিন।
7. `Detect` দিয়ে API/DOM state দেখতে পারবেন। `Force Send` শুধু দরকার হলে ব্যবহার করুন।

## কীভাবে "থামা" ধরা হয় (v0.3.0)
- **Primary (API, authoritative):** OpenCode local server API (`/api/event` SSE + `/api/session/active` poll) ব্যবহার করে।
  - `session.execution.started` = Working
  - `session.execution.succeeded/failed/interrupted` + active session না থাকা = stopped/idle
  - Permission/Form pending থাকলে sending block হবে (waiting for you)
- **Fallback (DOM):** API unavailable হলে old DOM heuristic ব্যবহার হবে, কিন্তু conservative mode-এ।
- Auto-send করার আগে আবার API দিয়ে running/permission/form চেক করা হয়।
- Prompt-এ আগে থেকে অন্য টেক্সট থাকলে overwrite করবে না।
- একটি run/stop cycle দেখার পর বা confirmed idle state অনুযায়ী পাঠায় (duplicate/spam কমাতে)।

## Notes / সীমাবদ্ধতা
- এটি শুধু ব্রাউজার ট্যাবে কাজ করে; ট্যাব/ব্রাউজার বন্ধ থাকলে কাজ করবে না।
- OpenCode local web/server (`127.0.0.1:28894`) চালু থাকতে হবে।
- API auth/connection না পেলে extension Unknown/connection-lost দেখাবে এবং অন্ধকারে auto-send করবে না।
- `Ignore stop detection` fallback-এর জন্য, কিন্তু API যদি বলে OpenCode running আছে তখনও send হবে না।

## ফাইল
- `manifest.json`
- `bridge-main.js` (page-context bridge for API/SSE)
- `content.js`
- `styles.css`
- `README.md`

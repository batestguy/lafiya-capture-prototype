# Phone microphone test — please run this on the real Android phone

This settles what the computer tests cannot: a real phone microphone,
real phone browser, real permission prompt. About 15 minutes.
Use your own voice reading anything plain (or the radio) — this is a
practice test, not a real session recording.

## Set-up (one time, on the computer)

The demo page runs on this computer only, and phone browsers only allow
the microphone on secure pages. The reliable way to test is a USB cable:

1. Start the demo on the computer as usual:
   `.venv\Scripts\python.exe integrations\speech\demo\server.py`
2. Connect the phone by USB, turn on **USB debugging** on the phone
   (Settings → Developer options), and on the computer run:
   `adb reverse tcp:8765 tcp:8765`
   (No `adb` on the computer? Chrome itself can forward the port:
   open `chrome://inspect` on the computer, choose port forwarding,
   forward `8765`, then use the same phone address below. If that
   also fails, say so when you report back — we will pick another
   way. Do not use a plain network address like
   `http://192.168...` for this test: the page will load, but the phone
   browser will refuse the microphone because that address is not secure.
   The page now says this in plain words if it happens.)
3. On the phone, open Chrome and go to: `http://127.0.0.1:8765`

## The 30-second test

1. Tap **Start microphone recording**. Chrome will ask for microphone
   permission — tap **Allow**.
2. Speak for about 30 seconds. If the button keeps you waiting and
   nothing happens, the permission was not given — note exactly what
   the page says and report it (below).
3. Tap **Stop and use recording**. The page should say
   "Recording captured".
4. Tap **Upload clip**. The page should say "Uploaded. pair_id=…"
   and name the clip `microphone.wav`. Write down that pair number.
5. Play it back: open a second tab and go to
   `http://127.0.0.1:8765/api/pairs/<pair number>/audio`
   (type the real pair number instead of `<pair number>`).
   You should hear your own 30 seconds clearly.

**Pass** = steps 1–5 all work and the playback sounds like you.
**Fail** = any step stops, errors, or the playback is silent/garbled.
Either way, report what the page said, word for word, and tell us
which step failed.

## The 10-minute battery and storage check (optional, after the short test passes)

1. Record for a full 10 minutes, stop, and upload the same way.
2. Note: phone battery % before and after, whether the phone got hot,
   and whether the upload finished.
3. For size: a 10-minute clip stored here is about 19 MB on the
   computer. The phone itself keeps no copy after upload —
   the recording is converted in the browser's memory, so a very long
   recording on a low-memory phone is the thing this step checks.

## What to report back

Answer these four things, short is fine:

1. Did Chrome ask for the microphone, and did you tap Allow? 
2. Did Upload show a pair number and `microphone.wav`?
3. Could you hear yourself clearly in the playback? How long was the clip?
4. (If you did the 10-minute check) battery used, heat, and did the
   upload finish?

Anything that failed: the exact words on the screen, and which step.

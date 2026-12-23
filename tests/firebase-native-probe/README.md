# نمونهٔ محلی Rust و Swift

Rust یک شیء Swift را از طریق ABI سی می‌سازد، نتیجهٔ ساختگی نشست را به آن می‌دهد و وضعیت را از همان کتابخانهٔ پویا می‌خواند. هر آزمون شیء مستقل دارد. شناسهٔ درخواست نتیجهٔ دیرهنگام را پس از لغو، خروج یا ابطال از درخواست معتبر جدا می‌کند. در این نمونه، اتمی بودن دسترسی تحت هم‌زمانی واقعی ارزیابی نشده است. «مجوز اسکن» فقط یک نتیجهٔ بولی از وضعیت برگشتی است و هیچ اسکن یا عملیات فایل انجام نمی‌شود.

## اجرا

از ریشهٔ مخزن، روی مک با Xcode و Rust 2024 اجرا کنید.

```bash
./tests/firebase-native-probe/run.sh
```

اگر Rust روی `PATH` نیست، روی میزبان فعلی می‌توان مستقیم از ابزار محلی استفاده کرد.

```bash
RUSTC="$HOME/.codex/spaceglance-MVP-ipiacl/toolchain/rustup/toolchains/stable-aarch64-apple-darwin/bin/rustc" \
  ./tests/firebase-native-probe/run.sh
```

برای محل نصب دیگری از Xcode، متغیر `DEVELOPER_DIR` را به پوشهٔ `Contents/Developer` همان نصب بدهید. ساخت بدون دریافت وابستگی است. پوشهٔ موقت ساخت و کش ماژول بعد از اجرا حذف می‌شوند. خروجی `vtool` حداقل نسخهٔ ثبت‌شده در هر دو Mach-O را نشان می‌دهد. خروجی `otool` وابستگی داینامیک Rust را نشان می‌دهد.

## ساخت با SDKهای واقعی

با Xcode کامل 26.2 یا بالاتر و Rust 2024، از ریشهٔ مخزن اجرا کنید. همان تنظیم `RUSTC` بالا برای این فرمان هم معتبر است.

```bash
./tests/firebase-native-probe/run-sdk.sh
```

SwiftPM نسخهٔ Firebase را روی `13.3.0` و Google Sign-In را روی `10.1.0` ثابت می‌کند و وابستگی‌های گذرا را از `Package.resolved` می‌خواند. ساخت به دانلود عمومی از GitHub و میزبان فایل‌های باینری SDK نیاز دارد. اسکریپت ساخت، کش و بستهٔ آزمایشی را در پوشهٔ موقت خارج از مخزن نگه می‌دارد و در پایان پاک می‌کند. حجم پوشهٔ موقت در انتهای ساخت حدود ۲٫۴ GiB بود. گزینهٔ `--keep-app` فقط بستهٔ امضاشدهٔ آزمون را در یک پوشهٔ موقت جدا نگه می‌دارد و مسیرش را چاپ می‌کند.

در این مسیر، Rust همان کتابخانهٔ نشست Swift را با چهار SDK واقعی بار می‌کند. آزمون اضافه وجود APIهای لینک‌شده را از طریق پل C بررسی می‌کند. بستهٔ آزمایشی فایل پیکربندی Firebase یا اعتبارنامه ندارد و آزمون هیچ سرویس Firebase یا جریان ورود را راه‌اندازی نمی‌کند.

## شواهد اجرای محلی

میزبان macOS 27.0.1 روی arm64، Xcode 27.1 و Rust 1.100.1. کامپایل Swift و Rust، لینک پویا و اجرای محلی موفق بودند. در هر دو Mach-O مقدار `minos 12.0` ثبت شد. رفتار روی خود macOS 12 و معماری Intel اجرا نشده است.

| آزمون با ورودی ساختگی | نتیجه | شاهد |
|---|---|---|
| اجرای اول آفلاین | موفق | `first_launch_offline_stays_locked` |
| لغو، کلیک تکراری و تلاش مجدد | موفق | `cancelled_sign_in_stays_locked_and_can_retry` |
| قبول نشست بازیابی‌شده بدون تماس شبکه | موفق | `locally_restored_session_allows_scan_without_network` |
| خروج | موفق | `sign_out_closes_access` |
| پاسخ ورود دیرهنگام پس از خروج | موفق | `late_sign_in_after_sign_out_cannot_reopen_access` |
| ابطال تأییدشده هنگام بازیابی | موفق | `confirmed_revocation_invalidates_pending_restore` |
| سهمیهٔ ورود اولیه و سهمیهٔ سرویس ابری پس از ورود | موفق | `auth_quota_stays_locked_but_cloud_quota_preserves_access` |

## مرز اعتبارسنجی SDK

| مرحله | وضعیت |
|---|---|
| کامپایل و لینک چهار SDK | موفق روی macOS 27.0.1 arm64 با Xcode 27.1. هر دو Mach-O مقدار `minos 12.0` دارند و `otool -L` لینک فایل اجرایی Rust به `@rpath/libsession_probe.dylib` را نشان می‌دهد. |
| بسته‌بندی و اجرای محلی | موفق برای بستهٔ مستقل آزمون. `plutil` چهار Privacy Manifest را تأیید کرد. `codesign --verify --deep --strict` موفق بود. هر هشت آزمون در بستهٔ جابه‌جاشده، پس از پاک شدن پوشهٔ ساخت، دوباره پاس شدند. |
| اجرای نمونه روی macOS 12، اجرای Intel و بسته‌بندی محصول Tauri | اجرا نشده. بسته‌بندی پوستهٔ مستقل Tauri در بخش بعد ثبت شده است. |
| امضای توزیع، Keychain و بازگشت مرورگر | اجرا نشده. روی میزبان هویت معتبر امضای کد در بررسی محلی پیدا نشد. بستهٔ مستقل با امضای `ad hoc` بررسی شد. |
| ورود واقعی Apple و Google، بازیابی SDK، عملیات Firestore و Remote Config و حذف حساب | مسدود در این مرحله. آزمون زنده به پیکربندی اپ آزمون Firebase، امضا و قابلیت‌های متناظر و حساب آزمایشی مجاز وابسته است. |

اجرای کامل `run-sdk.sh --keep-app` با فایل قفل هم موفق بود. برای این تکرار، SwiftPM مخزن‌های Git را از نسخه‌های محلیِ دریافت‌شده در اجرای اول خواند و آرشیوهای باینری را دوباره از میزبان SDK دریافت کرد. بستهٔ نهایی حدود ۳۵ MiB بود.

پیش از ادغام، همین بسته را روی macOS 12 اجرا کنید. برای اعتبارسنجی ورود و بازیابی نشست، مرحلهٔ جداگانه‌ای با امضا و قابلیت‌های متناسب و پیکربندی آزمایشی لازم است.

## آزمون بستهٔ مستقل Tauri

مسیر بسته‌ای را بدهید که اجرای `run-sdk.sh --keep-app` چاپ کرده است. اسکریپت کتابخانه و منابع همان بسته را به پوستهٔ آزمایشی می‌برد و ساخت SDK را تکرار نمی‌کند.

```bash
./tests/firebase-native-probe/run-tauri.sh /path/to/SpaceGlanceFirebaseProbe.app --keep-app
```

این فرمان به Xcode، Node، Python 3، `cargo` و `rustc` روی `PATH` و Tauri CLI نصب‌شدهٔ همین پروژه نیاز دارد. اگر از ابزار محلی این مک استفاده می‌کنید، پیش از فرمان بالا این دو متغیر را تنظیم کنید.

```bash
export CARGO_HOME="$HOME/.codex/spaceglance-MVP-ipiacl/toolchain/cargo"
export PATH="$HOME/.codex/spaceglance-MVP-ipiacl/toolchain/rustup/toolchains/stable-aarch64-apple-darwin/bin:$PATH"
```

ساخت Cargo به‌صورت پیش‌فرض آفلاین است. اسکریپت از رجیستری محلی یک نسخهٔ موقت می‌سازد و نسخه‌ها و checksumهای crateهای نمونه را با فایل قفل محصول تطبیق می‌دهد. اگر crate لازم در کش موجود نباشد، اجرای `CARGO_NET_OFFLINE=false` اجازه می‌دهد فقط وابستگی‌های Cargo در همان محل موقت دریافت شوند. Tauri CLI از نوع `.app` بسته می‌سازد. اسکریپت بسته را با امضای `ad hoc` امضا و جابه‌جا می‌کند، خروجی ساخت را پاک می‌کند و فایل اجرایی را در محل جدید می‌آزماید. حجم ساخت موقت حدود ۱٫۱ GiB و اندازهٔ بسته حدود ۵۷ MiB بود. `--keep-app` فقط بستهٔ آزموده‌شده را نگه می‌دارد.

روی macOS 27.0.1 arm64 با Xcode 27.1، Tauri 2.12.7، Wry 0.57.3 و Tauri CLI 2.12.6، هر دو اجرای زیر موفق بودند. WebView با `visible: false`، بدون درخواست فوکوس هنگام ساخت و در حالت خصوصی راه می‌افتد. Rust هنگام پایان، مخفی بودن پنجره را بررسی می‌کند. حالت نشست از آرگومان اجرای بومی تعیین می‌شود و JavaScript فقط وضعیت و نتیجهٔ عملیات نمونه را می‌خواند.

| آزمون | شاهد |
|---|---|
| نشست ساختگی موجود نیست | Rust در پاسخ به IPC مقدار `sign_in_required` برگرداند. `sample_requests=1 sample_effects=0` |
| نشست ساختگی در Swift بازیابی شده است | JavaScript پاسخ `sample_complete` گرفت. `sample_requests=1 sample_effects=1` |
| مسیر WebView به Rust و Swift | هر دو اجرا `webview_visible=false linked_sdks=4 packaged_manifests=4` ثبت کردند. JavaScript نام هر چهار SDK را بررسی کرد و Rust حضور فایل‌های Privacy Manifest را در منابع بسته سنجید. |
| بسته پس از جابه‌جایی | `codesign --verify --deep --strict` موفق بود. `vtool` مقدار `minos 12.0` را برای فایل اجرایی و کتابخانه ثبت کرد و `otool -L` پیوند به `@rpath/libsession_probe.dylib` و WebKit سیستم را نشان داد. |

اثر عملیات در این آزمون فقط افزایش یک شمارندهٔ درون حافظه است. اجرای روی macOS 12 و Intel، بستهٔ محصول و امضای توزیع، ورود زنده، Keychain، بازگشت مرورگر و بازیابی واقعی SDK همچنان به آزمون جداگانه نیاز دارند.

## ابزار آزمون ورود بومی

این ابزار از پنجرهٔ سادهٔ AppKit برای ارائهٔ Google Sign-In یا Sign in with Apple استفاده می‌کند و اعتبارنامهٔ حاصل را به FirebaseAuth می‌دهد. ساخت کاملاً محلی است و از کتابخانه و بسته‌های منابع خروجی اجرای قفل‌شدهٔ قبلی استفاده می‌کند. اعلان‌های Objective-C در `native-auth/SDKSurface.h` به APIهای عمومی دو نسخهٔ ثابت محدودند. آزمون محلی نمادها و selectorهای لازم را در همان کتابخانه بررسی می‌کند. [Firebase و Google](https://firebase.google.com/docs/auth/ios/google-signin) · [Firebase و Apple](https://firebase.google.com/docs/auth/ios/apple)

```bash
./tests/firebase-native-probe/build-native-auth.sh /path/to/SpaceGlanceFirebaseProbe.app --keep-app
```

اسکریپت فقط آزمون‌های غیرتعاملی را اجرا می‌کند. گزینهٔ `--keep-app` اسکلت بسته را خارج از مخزن نگه می‌دارد. بستهٔ خروجی هنوز منتظر پیکربندی و امضای توسعه است. برای بررسی غیرتعاملی بسته‌ای که مسئول هماهنگی بعداً آماده می‌کند، مسیر فایل اجرایی را در متغیر `probe` بگذارید.

```bash
probe="/path/to/SpaceGlanceNativeAuthProbe.app/Contents/MacOS/native-auth-probe"
"$probe" --check google
"$probe" --check apple
```

پیش‌نیازهای این دو بررسی عبارت‌اند از فایل کلاینت Firebase برای پروژهٔ `spaceglance` و Bundle ID برابر `com.deviatech.spaceglance` در منابع بسته، `Contents/embedded.provisionprofile` و امضای معتبر Apple Development برای همان اپ و پروفایل. بررسی محلی تاریخ پروفایل، انطباق تیم، گواهی و گروه Keychain و مجوز شبکهٔ بستهٔ Sandbox را می‌سنجد. برای Apple، قابلیت Sign in with Apple باید در پروفایل و امضای برنامه حاضر باشد. برای Google، کلاینت و طرح بازگشت در `Info.plist` باید با تنظیمات Firebase یکسان باشند. صاحب آزمون باید پوشش مک آزمایشی در پروفایل را در Xcode تأیید کند. پذیرش پروفایل واقعی این پروژه هنوز آزموده نشده است. [پروفایل‌های اپل](https://developer.apple.com/documentation/technotes/tn3125-inside-code-signing-provisioning-profiles) · [پیکربندی Google روی مک](https://developers.google.com/identity/sign-in/ios/start-integrating)

اجرای Google روی همین کاربر macOS فقط وقتی مجاز است که مسئول آزمون بداند هیچ نمونه‌ای با همین Bundle ID و گروه Keychain از Google Sign-In استفاده نکرده است. در طول آزمون، نمونهٔ دیگری با این گروه نباید ورود Google را شروع کند. SDK گوگل هنگام راه‌اندازی اولیه می‌تواند ورودی ذخیرهٔ قبلی را حذف کند. ابزار برای تأیید این پیش‌شرط، نشست یا آیتم موجود Keychain را جست‌وجو نمی‌کند. در صورت وجود نشست قبلی یا نامعلوم بودن سابقه، Google را در همین محیط اجرا نکنید. [راه‌اندازی Google Sign-In در نسخهٔ 10.1.0](https://github.com/google/GoogleSignIn-iOS/blob/10.1.0/GoogleSignIn/Sources/GIDSignIn.m)

برای Google، بررسی اولیه کنترل می‌کند که Chrome مرورگر پیش‌فرض وب باشد و پشتیبانی از نشست احراز هویت را اعلام کند. انتخاب پروفایل **DeviaTech** در پنجرهٔ Chrome بر عهدهٔ مسئول آزمون است. API عمومی Google Sign-In انتخاب یا اعتبارسنجی پروفایل Chrome را در اختیار نمونه نمی‌گذارد. تنظیمات مرورگر توسط ابزار تغییر نمی‌کنند. [انتخاب مرورگر نشست احراز هویت در macOS](https://developer.apple.com/documentation/authenticationservices/supporting-single-sign-on-in-a-web-browser-app)

پس از هماهنگی مالک و آماده شدن بستهٔ امضاشده، دستور جفت ابتدا پیش‌نیازهای هر دو مسیر را بررسی می‌کند و سپس Google و Apple را به همین ترتیب در دو فرایند جدا اجرا می‌کند. هر بار دکمهٔ همان ارائه‌دهنده را در پنجره بزنید. توقف یا شکست Google اجرای خودکار Apple را متوقف می‌کند و می‌توان Apple را جداگانه آزمود.

```bash
app="/path/to/SpaceGlanceNativeAuthProbe.app"
./tests/firebase-native-probe/run-native-auth-pair.sh --check "$app"
./tests/firebase-native-probe/run-native-auth-pair.sh --live "$app" --google-sdk-storage-unused --chrome-deviatech
"$app/Contents/MacOS/native-auth-probe" --live apple
```

`--check`، Firebase و جریان ارائه‌دهنده را راه‌اندازی نمی‌کند. نام برنامهٔ Firebase برای هر تلاش تازه است. نمونه قبل از راه‌اندازی Firebase با مشاهدهٔ تنظیم اشتراک نشست برای این پروژه متوقف می‌شود و تنها وجود تنظیم را می‌سنجد. پس از ورود، فقط برای شیء کاربری که همان تلاش ساخته و هنوز کاربر جاری SDK است، خروج محلی درخواست می‌شود. ابزار هیچ حساب یا مجوز سمت سرور را حذف نمی‌کند. خروج Firebase نتیجهٔ SDK دارد. Google Sign-In نتیجهٔ جداگانه‌ای برای حذف از Keychain برنمی‌گرداند و نمونه فقط پاک شدن کاربر در حافظهٔ SDK را می‌سنجد. [ذخیرهٔ نشست FirebaseAuth](https://github.com/firebase/firebase-ios-sdk/blob/13.3.0/FirebaseAuth/Sources/Swift/Auth/Auth.swift)

خروجی ترمینال فقط وضعیت ثابت نمونه را ثبت می‌کند. گزارش آزمون را از همین خروجی بردارید و لاگ عمومی سیستم را به اشتراک نگذارید.

| آزمون روی macOS 27.0.1 arm64 با Xcode 27.1 | نتیجه |
|---|---|
| ساخت و لینک به کتابخانهٔ اجرای پیشین | موفق. هر دو فایل Mach-O مقدار `minos 12.0` دارند و کتابخانه عیناً از بستهٔ قبلی کپی شد. |
| تشخیص APIهای پیوندخورده و ورودی‌های ساختگی | موفق. علاوه بر ورودی‌های پیکربندی، نام‌های متمایز Firebase، تشخیص تنظیم اشتراک، سیاست Chrome و شرط مالکیت برای پاک‌سازی بررسی شدند. |
| رد اجرای زنده بدون تأیید صریح و رد پیش‌نیازهای ناقص در حالت بررسی | موفق. اجرای Google بدون تأییدهای لازم، نبود فایل پیکربندی، نبود پروفایل و نبود امضای توسعه رد شدند. |
| توالی Google و Apple | موفق با فرایندهای ساختگی. ابتدا هر دو پیش‌نیاز بررسی شدند و در صورت خطای Google، Apple شروع نشد. |
| بررسی مثبت امضای توسعه و ورود واقعی | مسدود تا تحویل بستهٔ آزمون با تنظیمات مجاز، پروفایل و امضای توسعه. ورود، بازگشت مرورگر و دسترسی به Keychain در این مرحله اجرا نشدند. |

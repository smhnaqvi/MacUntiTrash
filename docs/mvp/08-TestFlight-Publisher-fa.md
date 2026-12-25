# تحویل SpaceGlance برای TestFlight مک

## پیام برای ناشر

سلام، لطفاً نسخهٔ جدید SpaceGlance را روی همان رکورد قبلی فقط برای تست خارجی TestFlight آماده کنید. نیازی به اضافه کردن من به تیم توسعه یا دادن دسترسی به گواهی‌ها نیست.

۱. لطفاً در تیم `7QXB6UZF49`، برای App ID فعلی `com.deviatech.spaceglance` قابلیت Sign in with Apple را بررسی و در صورت نیاز فعال کنید. تنظیم گروه قبلی را اگر وجود دارد حفظ کنید. برای اپ مستقل جدید از Primary App ID استفاده کنید. پروفایل توزیع Mac App Store Connect با مجوز Apple و گروه Keychain خود اپ بسازید و دانلود کنید. گواهی یا پروفایل در حال استفادهٔ نسخهٔ قبلی را لغو نکنید.

۲. پس از دریافت سورس نهایی و فایل کلاینت Firebase، طبق دستور زیر روی مک Apple Silicon خودتان با شمارهٔ بیلد جدید خروجی بگیرید. گواهی‌ها و کلیدهای خصوصی روی مک شما بمانند. فایل امضاشدهٔ SpaceGlance.pkg را با Transporter برای همان اپ بارگذاری کنید. گزینهٔ Internal Only را انتخاب نکنید.

۳. پس از Processing، در App Store Connect → SpaceGlance → TestFlight بیلد macOS را به گروه External Testing اضافه کنید. اگر گروه داخلی ندارید اول یک گروه داخلی بسازید. اطلاعات تست، حریم خصوصی و انطباق رمزنگاری را مطابق بیلد کامل کنید و در صورت درخواست برای TestFlight App Review بفرستید. بعد از تأیید، تست را شروع کنید و برای ایمیلی که جداگانه می‌فرستم دعوت خصوصی بفرستید. شمارهٔ نسخه، بیلد و وضعیت دعوت را به من اطلاع دهید. انتشار عمومی یا لینک عمومی لازم نیست.

## اعلان نسخهٔ جدید

قبل از ساخت، [راهنمای اتصال Firebase به APNs و ارسال اعلان](09-Release-Alerts-fa.md) را اجرا کنید. پروفایل App Store باید مجوز Push Notifications برای محیط production داشته باشد. در مرحلهٔ تست، پیام عمومی ارسال نکنید.

## اجرای ناشر

برای این بیلد به Xcode کامل، Swift 6.2 یا جدیدتر سازگار با وابستگی‌های قفل‌شده، Rust پایدار، Node.js 22.12 یا بالاتر و npm نیاز است. فایل `GoogleService-Info.plist` متعلق به کلاینت macOS در پروژهٔ `spaceglance` را خارج از مخزن بگذارید. فایل service account، کلید خصوصی Apple، رمز یا توکن برای این مرحله لازم نیست بین طرفین ردوبدل شود.

در ریشهٔ سورس نهایی اجرا کنید. مقادیر داخل <> را جایگزین کنید. برای بیلد از شمارهٔ استفاده‌نشده و بالاتر از آخرین بیلد این اپ استفاده کنید. نسخهٔ فعلی سورس `0.1.8` است. ابتدا پذیرفته شدن همین نسخه را در App Store Connect بررسی کنید. اگر نسخه بسته شده، نسخهٔ باز بعدی را با مالک هماهنگ کنید.

```bash
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
export APPLE_TEAM_ID=7QXB6UZF49
export APPLE_SIGNING_IDENTITY='<exact Apple Distribution certificate name>'
export APPLE_INSTALLER_SIGNING_IDENTITY='<exact Mac Installer Distribution certificate name>'
export APP_STORE_PROVISION_PROFILE='/absolute/path/SpaceGlance.provisionprofile'
export GOOGLE_SERVICE_INFO_PLIST='/absolute/path/GoogleService-Info.plist'
export APPLE_BUILD_NUMBER='<new build number>'
export SPACEGLANCE_AUTH_SCRATCH_DIR="$HOME/Library/Caches/SpaceGlance/SwiftPM"
npm ci
npm run build
node --test tests/account.mjs tests/auth-build.mjs tests/notify-release.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run release:app-store
```

اگر SwiftPM هنگام دریافت آرشیوهای Firebase از dl.google.com خطای ۴۰۴ داد، پس از تشکیل پوشهٔ checkouts با همان متغیرهای محیطی، `node scripts/cache-auth-sdk.mjs` و سپس `npm run release:app-store` را اجرا کنید. این ابزار قبل از استفاده، هر آرشیو دریافتی از مسیر جایگزین گوگل را با checksum ثبت‌شده در مانیفست بسته تطبیق می‌دهد. خطای عدم تطابق را نادیده نگیرید.

فقط خروجی موفق `src-tauri/target/release/bundle/macos/SpaceGlance.pkg` را آپلود کنید. خروجی `release:local` بدون امضاست. اسکریپت برای معماری مک سازنده کامپایل می‌کند. این مسیر به‌تنهایی بیلد Universal برای مک‌های اینتل تولید نمی‌کند.

## What to Test

Sign in with Apple or Google, cancel and retry, then scan a disposable test folder. Quit and reopen offline with a saved session. Sign out in Settings and verify scanning stays locked after relaunch. Test account deletion only with a disposable account. Do not move real files to Trash.

## پیش از ارسال برای بررسی

- اگر کاربر بدون دسترسی به تیم ناشر است، دعوت خارجی با ایمیل کافی است. یک حساب آزمایشی قابل استفاده و توضیح مراحل ورود را در بخش مخصوص بازبین ارائه کنید. اطلاعات شخصی ناشر را به اشتراک نگذارید.
- رفتار اجباری ورود برای همه یکسان است. اسکن محلی است و الزام ورود برای آن ریسک رد شدن طبق بند ۵٫۱٫۱(v) دارد. برای بازبین دلیل واقعی نیاز به حساب را توضیح دهید. دسترسی پنهانی یا ادعای قابلیت ارائه‌نشده اضافه نکنید.
- سیاست حریم خصوصی، اطلاعات جمع‌آوری دادهٔ SDKها، اطلاعات تماس، App Privacy و پاسخ‌های Export Compliance را با بیلد نهایی تطبیق دهید. هنگام بررسی خطا، اطلاعات حساب و توکن را از گزارش حذف کنید.
- بیلد TestFlight جایگزین آزمون نسخهٔ دانلودی سایت نمی‌شود. برای آن نسخه به Developer ID، پروفایل متناسب و بررسی جداگانهٔ notarization نیاز است.

راهنمای رسمی اپل برای [Sign in with Apple](https://developer.apple.com/help/account/capabilities/configure-sign-in-with-apple/)، [بارگذاری با Transporter](https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds/)، [تست خارجی](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers/) و [قوانین بررسی](https://developer.apple.com/app-store/review/guidelines/).

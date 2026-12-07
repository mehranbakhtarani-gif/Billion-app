# Billion.co

سامانه جامع حسابداری و مدیریت مالی با رابط فارسی و راست‌چین، معماری Offline-first و قابلیت نصب به‌صورت Progressive Web App (PWA).

## نسخه میزبانی‌شده (GitHub Pages)

> **هشدار انتشار:** این نسخه هنوز `NOT PRODUCTION READY` است. تا زمان تکمیل آزمون‌های عملیاتی، بازیابی، امنیت و سه‌دستگاهی، از آن برای ثبت یا نگهداری دفاتر مالی واقعی استفاده نکنید.

- برنامه: https://mehranbakhtarani-gif.github.io/Billion-app/
- مخزن: https://github.com/mehranbakhtarani-gif/Billion-app
- گزارش CI: https://github.com/mehranbakhtarani-gif/Billion-app/actions/workflows/ci.yml
- انتشار PWA: https://github.com/mehranbakhtarani-gif/Billion-app/actions/workflows/pages.yml

## قابلیت‌های اصلی

- حسابداری، اسناد، فاکتورها، خزانه‌داری و مدیریت طرف‌حساب‌ها
- کارکرد آفلاین و ذخیره‌سازی محلی
- نصب روی موبایل و دسکتاپ از طریق PWA
- همگام‌سازی ابری مستقل با کنترل تعارض و ثبت رویداد
- پشتیبان‌گیری و ابزارهای ممیزی فقط‌خواندنی

وضعیت ممیزی و موانع انتشار: [`docs/EXECUTION_BASELINE_2026-12-07.md`](docs/EXECUTION_BASELINE_2026-12-07.md) و [Issue #52](https://github.com/mehranbakhtarani-gif/Billion-app/issues/52).

## توسعه محلی

پیش‌نیاز: Node.js مطابق نسخه CI (24.12.0).

```bash
npm ci
npm run dev
```

## اعتبارسنجی و ساخت

```bash
npm run lint
npm run lint:eslint
npm test
npm run build
```

## انتشار

هر تغییر ادغام‌شده در شاخه `main` به‌طور خودکار وارد گردش کار GitHub Pages می‌شود. نصب وابستگی‌ها در CI و انتشار از `package-lock.json` و دستور `npm ci` استفاده می‌کنند تا ساخت قابل تکرار باشد.

## نکته داده‌ها

برای جلوگیری از از دست رفتن اطلاعات، Restore یا همگام‌سازی اولیه نباید جایگزین پشتیبان‌گیری و بررسی اختلاف داده‌ها شود. ابزار ممیزی پشتیبان در مسیر زیر در دسترس است:

https://mehranbakhtarani-gif.github.io/Billion-app/safety-backup-content-audit.html

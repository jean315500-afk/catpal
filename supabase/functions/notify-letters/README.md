# 노마드 마켓 흐름 운영 설정 (계정 · 환영 편지 · 매칭 · 이메일 알림 · 푸시 알림)

QR 방문자가 첫 편지를 Sophie에게 보내면 Sophie & Tori의 환영 편지가 한 번 자동으로 와요. 그다음 "Meet your first CatPal"로 실제 참가자와 연결되고, 새 편지가 도착하면 이메일로 알림을 받아요.

이 문서는 운영에 올리기 전에 필요한 설정을 순서대로 정리한 거예요. 모든 단계는 **Supabase 권한이 있는 분**이 해야 해요.

> 앱 코드는 아래 1번 SQL이 적용된 뒤에 배포해야 해요. SQL을 적용하기 전에 새 코드를 배포하면 "새 캣팔에게 보내기"가 동작하지 않아요. 화면에는 "CatPal’s database is not set up yet."이 떠요.

## 1. DB 마이그레이션

Supabase → SQL Editor에서 아래 순서로 한 번씩 실행해요. 다시 실행해도 안전해요.

1. 아직 실행하지 않은 이전 `supabase/fix-*.sql`이 있으면 날짜 순서대로 먼저 실행해요.
2. `supabase/fix-2026-11-14-origin-country.sql`을 실행해요. 3번에도 같은 내용이 들어 있어서 건너뛰어도 돼요.
3. `supabase/fix-2026-11-14-nomad-market.sql`을 실행해요.

3번에서 무엇이 추가되는지는 파일 맨 위 설명에 있어요. 기존 테이블·데이터는 지우지 않아요. 기존 정책 중 바뀌는 것은 편지 사진 스토리지 정책 2개뿐이에요. 규칙은 그대로이고, 폴더 이름이 대화 ID일 때만 검사하도록 안전장치를 넣었어요.

## 2. 인증 (Authentication) 설정

| 위치 | 설정 |
|---|---|
| Sign In / Providers → Anonymous | **켜기**. 지금처럼 가입 양식 없이 시작해요. |
| Sign In / Providers → Email | **켜기**, **Confirm email 켜기** |
| URL Configuration → Site URL | `https://catpal.app` |
| URL Configuration → Redirect URLs | `https://catpal.app/**` (테스트 사이트를 쓰면 그 주소도 추가) |
| Emails → SMTP Settings | **Custom SMTP 필수**. 기본 메일 서버는 한 시간에 몇 통만 보내서 현장에서 바로 막혀요. Resend를 쓰면 Resend의 SMTP 정보를 넣으면 돼요. |

- 익명 사용자가 이메일을 등록하면 확인 메일이 가요(템플릿: "Change Email Address").
- 링크를 열어야 그 주소가 계정에 붙어요. 확인 전에는 알림 메일이 가지 않아요.
- 다른 기기에서는 로그인 링크(템플릿: "Magic Link")로 같은 편지함에 들어와요.

## 3. 운영 계정 (Sophie)과 환영 편지

임의 값은 넣어 두지 않았어요. 아래 값을 직접 넣어야 환영 편지가 동작해요.

1. **Sophie 계정 만들기:** Sophie가 앱에서 첫 편지를 쓰고, Settings → 이메일 등록 → 메일의 링크를 열어 확인을 끝내요.
2. **Tori 사진 올리기:** Storage → `letters` 버킷에 `welcome/tori.jpg` 경로로 올려요. 실제 Tori 사진이어야 해요.
3. **SQL Editor에서 설정:** 이메일 주소만 실제 값으로 바꿔서 실행해요.

```sql
update public.app_config
   set operator_id = (select id from auth.users where email = 'SOPHIE_EMAIL_HERE'),
       welcome_photo_path = 'welcome/tori.jpg'
 where id = 1;
update public.profiles set role = 'operator'
 where id = (select operator_id from public.app_config where id = 1);
```

**선택 설정**

| 항목 | 기본값 | 바꾸는 법 |
|---|---|---|
| 환영 문구 | 요청하신 문구 | `app_config.welcome_text_named`(`{name}` 자리에 고양이 이름), `welcome_text_unnamed` |
| 환영 편지 도착까지 걸리는 시간 | 20초 | `welcome_delay_seconds` |
| 편지 비행 시간 배율 | 1 (나라 간 거리 기준, 30분~24시간) | `travel_scale`. 현장에서 바로 도착하게 하려면 `0` |
| 후원 링크 | 없음 (버튼 숨김) | `donation_url = 'https://…'`를 넣으면 설정 화면과 첫 교환 완료 화면에 보여요 |
| 테스트 계정 | — | `update profiles set role='test' where id='…'`로 매칭에서 빼요 |
| 계정 정지 | — | `update profiles set status='blocked' where id='…'` |

## 4. 이메일 알림 함수 배포

```bash
supabase functions deploy notify-letters --no-verify-jwt
```

```bash
supabase secrets set RESEND_API_KEY=re_xxx MAIL_FROM_ADDRESS="letters@인증한도메인" APP_URL="https://catpal.app" CRON_SECRET="길고-무작위한-문자열"
```

- `MAIL_FROM_ADDRESS`는 Resend에서 인증한 도메인의 주소여야 해요. 보내는 사람은 `CatPal <그 주소>`로 표시돼요.
- 설정이 하나라도 빠지면 함수가 500과 빠진 항목을 돌려줘요. 그때는 아무것도 "보냄"으로 표시하지 않아요.

## 5. 1분마다 실행 (Supabase Cron)

Database → Extensions에서 `pg_cron`과 `pg_net`을 켜고, SQL Editor에서 실행해요. `CRON_SECRET`은 4번과 같은 값으로 바꿔요.

```sql
select cron.schedule('catpal-notify-letters', '* * * * *', $$
  select net.http_post(
    url := 'https://xitqzmycuycindtbwiyw.supabase.co/functions/v1/notify-letters',
    headers := jsonb_build_object('content-type', 'application/json', 'x-cron-secret', 'CRON_SECRET_HERE'),
    body := '{}'::jsonb)
$$);
```

**한 번 실행할 때 하는 일**
1. 캣팔을 기다리는 편지를 다시 매칭해요.
2. 보낼 메일을 가져와요. 실행 한 번이 메일 하나씩만 맡아서 같은 메일이 두 번 나가지 않아요.
3. 보내기 직전에 상태를 다시 확인해요. 그사이 읽었거나 알림을 껐으면 건너뛰어요.
4. 메일을 보내요.

실패하면 1분 뒤, 5분 뒤에 다시 시도해요. 최대 3번까지이고, 오류 내용이 기록돼요.

## 6. 상태 확인

```sql
select status, count(*) from public.email_notifications group by 1;
select kind, status, attempts, last_error from public.email_notifications order by created_at desc limit 20;
select status, count(*) from public.match_requests group by 1;
```

함수 로그에는 처리한 개수만 남아요. 이메일 주소나 링크는 남기지 않아요.

| 상태 | 뜻 |
|---|---|
| `sent` | 보냄 |
| `skipped` | 알림을 끈 사람, 이메일 미확인, 이미 읽은 편지 |
| `failed` | 다시 시도 예정이거나 3번 모두 실패. `last_error` 확인 |

## 7. 푸시 알림 (휴대폰·브라우저 알림)

새 편지가 오면 휴대폰이나 브라우저 알림으로도 알려요. 이메일이 없는 방문자도 받을 수 있어요. 같은 `notify-letters` 함수가 1분마다 이메일과 함께 보내요. 5번 Cron은 그대로 두면 돼요.

1. **SQL:** `supabase/fix-2026-12-02-push.sql`을 SQL Editor에서 한 번 실행해요. 다시 실행해도 안전하고, 기존 테이블은 바꾸지 않아요.
2. **VAPID 키 만들기:** 내 컴퓨터에서 `npx web-push generate-vapid-keys`를 실행하면 Public Key와 Private Key가 나와요.
   - **Private Key는 비밀이에요.** Supabase Secrets에만 넣고, 채팅이나 저장소에 올리지 마세요.
   - 한 번 정한 키는 바꾸지 마세요. 바꾸면 이미 알림을 켠 기기에는 더 이상 알림이 가지 않아요.
3. **함수 설정과 배포:**
   ```bash
   supabase secrets set VAPID_PUBLIC_KEY="Public Key" VAPID_PRIVATE_KEY="Private Key" VAPID_SUBJECT="mailto:letters@인증한도메인"
   supabase functions deploy notify-letters --no-verify-jwt
   ```
   `VAPID_SUBJECT`는 푸시 서비스가 문제 있을 때 연락하는 주소예요. `https://catpal.app`도 돼요.
4. **앱 설정:** 앱을 빌드하는 곳(예: Vercel → Settings → Environment Variables)에 `VITE_VAPID_PUBLIC_KEY` = 같은 **Public Key**를 넣고 다시 배포해요. 이 값이 없으면 앱에 알림 버튼이 보이지 않아요(지금까지처럼).

**어디서 켜나요**
- 편지를 보낸 뒤 도착 화면의 **"답장 알림 받기"**
- 설정(또는 "내 편지 저장하기") 시트의 **"편지가 오면 이 기기로 알려주세요"**
- 아이폰은 Safari에서 바로 켤 수 없어요. **공유 → 홈 화면에 추가** 후, 홈 화면의 캣팔에서 켤 수 있어요(iOS 16.4 이상). 앱이 그렇게 안내해요.

**동작**
- 알림을 켠 **뒤에 도착한** 편지만 알려요. 켜는 순간 예전 편지 알림이 한꺼번에 오지 않아요.
- 보내기 직전에 다시 확인해요. 그사이 읽었거나 알림을 껐으면 보내지 않아요. 환영 편지는 알리지 않아요.
- 한 사람이 여러 기기에서 켤 수 있어요(최대 10대). 기기 하나라도 받으면 "보냄"이에요. 하나도 못 받았을 때만 1분, 5분 뒤 다시 시도해요.
- 브라우저가 구독을 없앤 기기(404/410)는 자동으로 지워요.
- 로그아웃하거나 "새 방문자로 처음부터 하기"를 누르면 그 기기의 알림이 꺼져요. 공용 기기에서 다른 사람 편지 알림이 오지 않아요.
- 알림 문구는 기기에서 쓰던 언어(한국어/영어, 나머지는 영어)로 가요. 누르면 그 편지가 열려요.

**상태 확인**
```sql
select status, count(*) from public.push_notifications group by 1;
select kind, status, attempts, last_error from public.push_notifications order by created_at desc limit 20;
select count(*) as devices, count(distinct user_id) as people from public.push_subscriptions;
```
함수 응답과 로그에는 `{"email": {...}, "push": {...}}`처럼 채널별 개수만 남아요. 설정이 빠진 채널은 `missing`에 무엇이 빠졌는지 나오고, 그 채널은 아무것도 보내거나 "보냄"으로 표시하지 않아요. 두 채널이 모두 설정이 빠졌을 때만 500이에요.

**코드 점검(선택):** `node --experimental-strip-types scripts/test-webpush.mjs`와 `scripts/test-notify-push.mjs`가 암호화·서명·발송 처리를 확인해요(Node 22.6 이상).

## 끄기

- **알림 끄기(이메일·푸시 모두):** `select cron.unschedule('catpal-notify-letters');`
- **푸시만 끄기:** Secrets에서 `VAPID_PRIVATE_KEY`를 지우고 함수를 다시 배포해요. 이메일은 그대로 가요.
- **환영 편지 끄기:** `update app_config set operator_id = null where id = 1;` 이후 첫 편지도 바로 매칭으로 가요.

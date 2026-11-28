# Tribune Desk dla Strapi 5

[English](README.md)

`strapi-plugin-tribunedesk` łączy serwis na Strapi 5 z [Tribune Desk](https://tribunedesk.com),
narzędziem redakcyjnym, które pisze artykuły. Wtyczka realizuje otwarte
[Tribune Desk CMS API](https://github.com/Tribunedesk/tribunedesk-cms-api) w kontrakcie **3.9.0-draft**,
poziomy 1–4, w tym samym zakresie co wtyczka Tribune Desk dla WordPressa:

| Poziom | Co dostaje serwis |
|---|---|
| 1. Dostawa artykułu | „Wyślij do CMS” w Tribune Desk tworzy w Strapi szkic, wpis zaplanowany albo opublikowany, z podpisem sprawdzanym według Standard Webhooks. |
| 2. Link zwrotny | Tribune Desk dostaje publiczny adres każdego opublikowanego wpisu, z ponowieniami. |
| 3. Pełna treść | Linki wewnętrzne, ramka „czytaj więcej”, pola SEO, autor, język, etykieta AI, kategorie i tagi. |
| 4. Biblioteka mediów | Biblioteka mediów Strapi i biblioteka zdjęć Tribune Desk synchronizują się w obie strony. |

Każdy poziom przechodzi `tdkit check` z [zestawu Tribune Desk CMS](https://github.com/Tribunedesk/tribunedesk-cms-kit)
(v1.8.2) na lokalnej atrapie Tribune Desk; CI uruchamia go przy każdej zmianie.

## Wymagania

- Strapi 5 (sprawdzone na 5.64.0), Node.js 20 lub nowszy, PostgreSQL, MySQL albo SQLite.
- Typ kolekcji dla artykułów z włączonym **Draft & Publish**.
- Od Tribune Desk (zapytaj swój kontakt): sekret podpisu (`whsec_…`) i adres webhooka ustawiony dla
  organizacji; token (`tdcms_…`) z `articles:read` i `articles:write`; dla biblioteki mediów też
  `media:read`, `media:write`, `settings:read` (i `backfill:write` do importu historycznego).
  Instalację i testy można zrobić, zanim to przyjdzie.

## Instalacja

```bash
npm install strapi-plugin-tribunedesk
npm run build      # przebudowuje panel admina z ekranem ustawień wtyczki
npm run start
```

Strapi sam włącza zainstalowaną wtyczkę. Przy pierwszym starcie wtyczka zakłada własne tabele
(`tribunedesk_*`). Strapi usuwa tabele wtyczki, której przy kolejnym starcie już nie ładuje, więc
odinstalowanie usuwa jej stan (który artykuł jest którym wpisem, pary mediów, kolejki); przed
odinstalowaniem zrób kopię bazy.

## Konfiguracja

1. Sekret i token wpisz do środowiska serwera Strapi (mają pierwszeństwo przed ekranem ustawień
   i nigdy nie pokazują się tam w całości):

   ```bash
   TD_WEBHOOK_SECRET=whsec_...         # w czasie rotacji dwie wartości oddzielone spacją
   TD_CMS_TOKEN=tdcms_...
   TD_SITE_URL=https://www.example.pl  # publiczny adres frontu
   TD_ADMIN_URL=https://cms.example.pl
   # TD_API_BASE=https://api.tribunedesk.com   (domyślnie)
   # TD_MEDIA_BASE_URL=https://cms.example.pl  (gdy adresy plików są względne)
   ```

2. W panelu Strapi otwórz **Settings → Tribune Desk → Integration**:
   - skopiuj **adres webhooka** (`https://<twoje-strapi>/api/tribunedesk/webhook`) i przekaż go
     kontaktowi w Tribune Desk albo wpisz w Tribune Desk Ustawienia → Integracje;
   - wybierz **typ treści** i zmapuj jego atrybuty: tytuł, slug, lead, treść, zdjęcie główne, autor,
     kategorie, tagi, pola SEO (`komponent.pole` sięga do pojedynczego komponentu, np.
     `seo.metaTitle`), etykieta AI (atrybut JSON) i „nie na Facebooka” (boolean). Nazwa, której typ
     treści nie ma, jest pomijana, więc własny schemat to kwestia konfiguracji, nie przeróbki;
   - ustaw **wzorzec permalinku** (`{siteUrl}/{slug}`, także `{documentId}` i `{id}`), domyślnego
     autora i, gdy ludzie już coś wyślą, przypisanie osób z Tribune Desk do autorów;
   - wybierz **Publish immediately** (nowy wpis bez trybu z Tribune Desk) i **Tribune Desk may not
     publish** (publikacja i planowanie z Tribune Desk liczą się jak brak trybu; domyślnie wyłączone);
   - włącz synchronizację **biblioteki mediów**, jeśli chcesz poziom 4, i zmapuj tekst alternatywny
     i podpis.

3. Trzymaj zegar serwera w synchronizacji (NTP): zegar przesunięty o ponad 5 minut psuje sprawdzanie
   podpisu i artykuły przepadają (`guide/1-article-delivery.md`, „Your answer”).

## Co działa w tle

Wtyczka rejestruje jedno zadanie cron Strapi, co minutę, w procesie serwera. Wykonuje zadania z
`guide/complete-integration.md`, „Background jobs”: ponowienia zdjęć, ponowienia linku zwrotnego
(od 5 min do 15 h), publikację zaplanowanych wpisów, cogodzinny odczyt `image_hosts`, dobowy przebieg
kategorii i synchronizację mediów (pobieranie co 5 minut, własne zmiany co minutę). Każde zadanie
bierze blokadę w bazie, więc kilka instancji Strapi może działać równolegle. Strapi Community nie
planuje publikacji szkiców, więc wtyczka sama publikuje zaplanowane wpisy przez Document Service;
twoje własne hooki publikacji widzą to jak publikację redaktora.

## Twój front

Strapi jest headless, więc dwie rzeczy z poziomu 3 należą do frontu:

- **Etykieta AI.** Wypisz zmapowany atrybut JSON (`claims` i `jws`) w `<head>` strony artykułu jako
  JSON-LD (`guide/3-full-content.md`, „The AI label”); koduj go sam, np. `JSON.stringify` z
  zamienionym `<` (przykład w [README.md](README.md#your-frontend)).
- **Ramka „czytaj więcej”.** `GET /api/tribunedesk/read-more/:documentId` zwraca publiczne wpisy,
  które należą do ramki danego wpisu: `{"data":[{"documentId","title","url"}]}`.

Treść jest zapisywana jako przefiltrowany HTML w zmapowanym atrybucie (rich text albo text);
renderuj ją jako HTML.

## Komendy deweloperskie

`tdkit check` steruje integracją przez komendy, uruchamiane w projekcie Strapi:
`npx tribunedesk inspect|publish|taxonomy-sync|sync|media-inspect|media-add|media-edit|media-delete|reset|jobs`
(opis w [README.md](README.md#developer-commands)). Każda uruchamia Strapi bez serwera HTTP (5–10 s).

## Model treści demo i dlaczego taki

`demo/` ma najbardziej standardowy model newsowy dla Strapi 5, żeby pokazać wtyczkę bez założeń o
schemacie jednego wydawcy: `article` (Draft & Publish) z `title`, `slug`, `lead`, `content` (rich
text), `cover`, `author`, `category`, `tags`, `seo` (komponent `shared.seo`), `noFacebook`,
`aiProvenance` (JSON).

- **SEO jako komponent, nie wtyczka.** Strapi 5 nie ma oficjalnej wtyczki SEO; jego własne
  szablony przykładowe modelują SEO komponentem `shared.seo` (`metaTitle`, `metaDescription`).
- **i18n wyłączone.** Internacjonalizacja jest w rdzeniu Strapi 5, ale jej włączenie to decyzja
  serwisu. Artykuł demo nie jest lokalizowany; wtyczka obsługuje lokalizowany (`language` z dostawy
  staje się locale, jeśli serwis je ma). Do zmiany, gdy schemat klienta będzie lokalizowany.

Inny schemat to kwestia mapowania pól na ekranie ustawień.

## Strapi 4

Wtyczka celuje w Strapi 5. Wersja dla Strapi 4 zostawia kod protokołu (`server/src/lib`, kroki
dostawy, zadania, synchronizację mediów) i zmienia warstwę Strapi: Entity Service zamiast Document
Service (jeden wiersz z `publishedAt` zamiast szkicu i wersji opublikowanej), hook publikacji przez
lifecycle `afterUpdate`/`afterCreate` zamiast `strapi.documents.use()`, `cron.enabled: true` w
konfiguracji, unikalny indeks z migracji zamiast surowego modelu, admin na `@strapi/helper-plugin`
i Design System v1. Pełna tabela: [README.md](README.md#strapi-4).

## Ograniczenia

- Tylko tryb webhooka: tryb odczytu (serwis bez publicznego adresu) nie jest zbudowany.
- Atrybut treści musi przechowywać HTML (rich text albo text); atrybut `blocks` Strapi nie jest
  jeszcze obsługiwany.
- Biblioteka mediów Strapi nie ma pola opisu: `description` z Tribune Desk nie jest zapisywany.
- Pliki wysłane w imporcie historycznym nie dostają pary, dopóki Tribune Desk ich nie zaimportuje;
  ich późniejsze zmiany idą, gdy para jest znana.
- Typ treści z lokalizacją dostaje `language` z dostawy jako locale, jeśli takie istnieje; w
  przeciwnym razie domyślne locale (i wpis w dzienniku).

## Bezpieczeństwo

- Każda dostawa jest sprawdzana na surowych bajtach przed parsowaniem (HMAC-SHA256, porównanie w
  stałym czasie, 5 minut). Bez sekretu każda dostawa dostaje 401.
- Treść przechodzi przez `sanitize-html` z listą dozwolonych z `guide/complete-integration.md`;
  osadzenia zostają tylko z odtwarzaczy YouTube, Vimeo, X, Instagram, TikTok i Facebook,
  sprawdzanych na sparsowanym adresie.
- Zdjęcia są pobierane tylko z hostów, które podaje Tribune Desk (`image_hosts`), po https.
- Token idzie tylko na adres API po https, nigdy z przekierowaniem.

## Licencja

MIT, zobacz [LICENSE](LICENSE).

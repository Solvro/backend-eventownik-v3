# Aplikacja mobilna - jak działa i jak z niej korzystać z API

Dla osób robiących aplikację mobilną. Dokładny schemat endpointów i danych jest w [`mobile-api.openapi.yaml`](mobile-api.openapi.yaml), tutaj jest to, czego w schemacie nie widać.

## Jak pracujemy na schemacie

Front i backend implementują według tego samego pliku, w dowolnej kolejności. Coś może być gotowe tylko po jednej stronie i nic się przez to nie psuje.

- **Zmiana zaczyna się od schematu**, a druga strona dostaje o niej znać. Dopiero potem zmieniamy kod.
- Schemat obejmuje wszystko, co ma działać do końca stycznia. Czat i reszta lutego dojdą później.
- `x-issue` przy endpoincie to task backendowy. `x-status: waiting` znaczy, że endpoint czeka na decyzję i może się zmienić.
- Nazwy są jeszcze do ruszenia. Jeśli coś Wam nie pasuje, najtaniej zmienić to teraz.

Przydatne komendy:

```bash
npx openapi-typescript mobile-api.openapi.yaml -o src/api/types.ts   # typy
npx @stoplight/prism-cli mock mobile-api.openapi.yaml                # serwer z przykładowymi danymi
```

Podgląd jak w Swaggerze: wklejcie plik do [editor.swagger.io](https://editor.swagger.io).

## Potrzebne od Was

1. **Sposób wysyłki powiadomień.** Najpilniejsze, bo bez tego nie wyślemy żadnego pusha. Proponujemy FCM na Androidzie i iOS. Uwaga: `@capacitor/push-notifications` na iOS zwraca [token APNs, a nie FCM](https://capacitorjs.com/docs/apis/push-notifications), więc potrzebny jest np. [`@capacitor-firebase/messaging`](https://github.com/capawesome-team/capacitor-firebase/tree/main/packages/messaging).
2. **Jak aplikacja trafi na telefony na obóz.** Sklepy wymagają usuwania konta, a przy zdjęciach uczestników także [zgłaszania i blokowania](https://developer.apple.com/app-store/review/guidelines/#user-generated-content). Jedno i drugie jest planowane później niż styczeń.
3. **Adresy, spod których aplikacja woła API.** Domyślnie w Capacitorze `capacitor://localhost` (iOS) i `https://localhost` (Android). Dajcie znać, jeśli zmieniacie [`server` w konfiguracji](https://capacitorjs.com/docs/config).

## Jak działa aplikacja

1. **Logowanie.** Uczestnik podaje mail z zapisów na event i wpisuje kod z wiadomości. Nie ma hasła ani rejestracji, jedno konto działa na wszystkie jego eventy.
2. **Wybór eventu.** Widzi eventy, na które jest zapisany i które mają włączoną aplikację. Jeśli jest jeden, aplikacja otwiera go od razu. Dostęp trwa do 7 dni po końcu eventu.
3. **Strona główna.** Kafelki z ogłoszeniami nadawanymi na określony czas i włączone gry.
4. **Informacje.** Harmonogram, mapki, numery SOS, FAQ i linki.
5. **Profil.** Nazwa, zdjęcie i bio, osobne dla każdego eventu, do tego własne dane z zapisów i kod QR.
6. **Sztab.** Zwykli uczestnicy z dodatkowymi uprawnieniami, w tej samej aplikacji i na tym samym koncie. Widzą dodatkowe kafelki: skaner, uczestnicy, listy obecności, nadawanie ogłoszeń, prowadzenie gier.
7. **Powiadomienia.** Ogłoszenia, przypomnienia przed punktami harmonogramu i gry.

## Zasady wspólne

**Błędy.** Decyzje podejmujcie po `code`, nie po `message`.

| Status | `code`               | Co zrobić                                                                                   |
| ------ | -------------------- | ------------------------------------------------------------------------------------------- |
| 401    | -                    | odświeżyć token, a gdy odświeżenie też da 401, wrócić do logowania                          |
| 403    | `no_event_access`    | wrócić do listy eventów. Powodu celowo nie podajemy, np. ktoś może być na liście rezerwowej |
| 403    | `profile_required`   | pokazać ekran ustawienia nazwy                                                              |
| 403    | `feature_disabled`   | gra została wyłączona, odświeżyć konfigurację eventu                                        |
| 403    | `missing_permission` | Sztab stracił uprawnienie, odświeżyć `/me`                                                  |
| 409    | zależy od endpointu  | stan się zmienił, odświeżyć dane                                                            |
| 429    | -                    | spróbować później                                                                           |

**Listy z `hasMore`** (ogłoszenia, galeria) idą od najnowszych. Starsze pobieracie przez `before`, a nowości przez ponowne pobranie bez `before` i scalenie po `uuid`. Na żywo nic nie przychodzi, wystarczy odpytywanie i odświeżenie po pushu.

**Zdjęcia.**

- Wgrywanie ma dwa kroki: `POST /app/{eventId}/media` zwraca `id`, które wysyłacie potem jako `photoId`.
- Adresy zdjęć wygasają po godzinie. Plik trzymajcie w cache po `id`, nigdy po adresie.
- Przyjmujemy JPEG, PNG i WebP. HEIC z iPhone'a trzeba zamienić na JPEG przed wysłaniem.

**Inni uczestnicy** są widoczni tylko przez profil (`Profile.uuid`). `participantUuid` innej osoby dostaje wyłącznie Sztab.

**Daty** są w UTC, aplikacja pokazuje czas `Europe/Warsaw`.

## Logowanie

- `refresh_token` przychodzi w treści odpowiedzi. Trzymajcie go w bezpiecznym magazynie systemu (Keychain / Keystore), nie w `localStorage`.
- Zgubiona odpowiedź na odświeżenie nie wylogowuje, można powtórzyć ze starym tokenem.
- Limit to 3 prośby o kod na 15 minut, więc "wyślij ponownie" powinno mieć odliczanie.
- Backend nie powie, że maila nie ma w systemie. Napiszcie np. "jeśli ten adres jest zapisany na event, wysłaliśmy kod".

## Praca bez zasięgu

Na stoku może nie być internetu. Na telefonie muszą być: harmonogram, numery SOS, mapki (pliki, nie adresy), własny QR, a u Sztabu także klucz do QR i otwarte listy obecności.

**Listy obecności offline:**

1. Przed wyjazdem aplikacja pobiera szczegóły listy i klucz z `qr-key`.
2. Skan sprawdza lokalnie, znajduje osobę po `participantUuid` z kodu i przenosi ją do obecnych.
3. Gdy wróci zasięg, wysyła wszystkie oznaczenia jedną paczką. Ponowne wysłanie tej samej jest bezpieczne.
4. `NOT_EXPECTED` (np. zły autokar) nie zapisuje obecności. Pokażcie ostrzeżenie, a po potwierdzeniu wyślijcie ten wpis z `force: true`.

**Sprawdzanie QR offline.** Format kodu:

```ts
// qr = base64url(JSON) + "." + base64url(podpis Ed25519)
type QrPayload = {
  v: 1;
  participantUuid: string;
  eventUuid: string;
  iat: number;
  exp: number;
}; // sekundy
```

- Base64url jest bez dopełnienia (`=`).
- Podpis obejmuje bajty ASCII pierwszego segmentu, czyli tekst base64url sprzed kropki (jak w JWT), a nie zdekodowany JSON.
- Klucz z `qr-key` to surowe 32 bajty klucza publicznego Ed25519 w base64url (43 znaki, to samo co `x` w JWK).
- Kod jest nieważny, gdy `teraz >= exp`. `exp` to koniec eventu + 7 dni.
- Kod ma dziś około 290 znaków. Backend odrzuca dłuższe niż 512.

Trzeba sprawdzić `v`, podpis, `eventUuid` i `exp`. Offline wiadomo tylko, że kod jest ważny, karta uczestnika wymaga połączenia. Starsze WebView nie mają Ed25519 w WebCrypto, bezpieczniej wziąć bibliotekę.

## Powiadomienia

- Telefon rejestrujcie po zalogowaniu i przy każdej zmianie tokenu. Wylogowanie samo go usuwa.
- Push z ogłoszeniem zawiera tylko tytuł, resztę pobieracie po otwarciu.
- `deepLink` zawsze ma w sobie event, bo push może dotyczyć innego niż otwarty:

| `deepLink`                               | Kiedy                                    |
| ---------------------------------------- | ---------------------------------------- |
| `/events/{eventId}/announcements/{uuid}` | ogłoszenie                               |
| `/events/{eventId}/schedule/{uuid}`      | przypomnienie przed punktem harmonogramu |
| `/events/{eventId}/games/{gameKey}`      | start gry albo wynik                     |

## Ekrany, na które trzeba uważać

- **Ogłoszenia:** chowajcie kafelek po `visibleUntil` bez czekania na odświeżenie. Treść to zwykły tekst, nie HTML.
- **Nadawanie ogłoszenia:** push idzie do całego eventu i nie da się go cofnąć, więc poproście o potwierdzenie. `pushQueued: false` oznacza, że ogłoszenie jest, ale powiadomienie nie wyszło, i nadawca musi to zobaczyć.
- **Kafelki Sztabu:** pokazujcie na podstawie `sztabPermissions`. Uprawnienia są niezależne, jedno nie zawiera drugiego.
- **Lista gier:** nieznany klucz pomińcie, w lutym dojdą nowe.
- **Gra nocna:** działa bez ustawionego profilu. Zapisy do drużyn są poza aplikacją.
- **Konkurs:** zdjęcie trafia do galerii dopiero po akceptacji Sztabu i może z niej później zniknąć.
- **Mafia:** robimy na samym końcu i może nie zdążyć. Kod gracza to inny kod niż QR uczestnika, więc na ekranach muszą się wyraźnie różnić.

## Luty

Jeszcze bez schematu, tylko żeby przewidzieć miejsce:

- **Czat:** pokoje tworzone z danych uczestnika, np. numeru pokoju, i przypięty na górze kanał nadawczy, w którym pisze tylko Sztab. Pokój może zniknąć razem z historią, gdy zmienią się dane uczestnika.
- **Odświeżanie na żywo:** strumień SSE z samymi sygnałami "coś się zmieniło", po których pobieracie dane zwykłym endpointem. Wbudowany [`EventSource`](https://developer.mozilla.org/en-US/docs/Web/API/EventSource) nie wysyła nagłówka z tokenem, więc dajcie znać, czy możecie czytać strumień przez `fetch`.
- **Blokowanie i zgłaszanie:** przy wiadomości, zdjęciu i profilu.
- **Bingo i BeerReal.**

## Kolejność

Mocki wystarczą do wszystkiego poza pushami i sprawdzaniem QR offline. Backend planuje wchodzić mniej więcej tak: logowanie i eventy, informacje, profil i QR, ogłoszenia, skaner i obecność, gry. Najwięcej niepewności po stronie aplikacji niosą skanowanie offline i powiadomienia, więc warto wcześnie zrobić na nie prototyp.

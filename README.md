# LiveQuiz

Ett eget quizsystem i stil med Kahoot, byggt för stora sällskap (100+ deltagare).
Deltagarna svarar på mobilen, storskärmen visar frågor, bilder och live-topplista,
och musiken spelas från värddatorn.

Det körs på **Cloudflare Workers + Durable Objects**, och koden ligger här på GitHub.
Ett quiz med ett par hundra deltagare ryms med god marginal i Cloudflares gratisnivå.

| Storskärm: lobby | Storskärm: fråga med bild |
|---|---|
| ![Lobby](docs/lobby.jpg) | ![Fråga](docs/fraga.jpg) |
| **Storskärm: facit** | **Storskärm: slutresultat** |
| ![Facit](docs/facit.jpg) | ![Slutresultat](docs/slutresultat.jpg) |

![Mobilvyerna](docs/mobil.jpg)

## Vad som ingår

- **Frågetyper:** flerval (2–6 alternativ, även sant/falskt), fritext med tolerans för små stavfel, och "slides" för rubriker som "Runda 2: Musik".
- **Bilder och musik** på vilken fråga som helst. Ljud kan starta mitt i en låt och stoppas efter X sekunder.
- **Poäng efter snabbhet:** ett rätt svar ger 500–1000 poäng beroende på hur snabbt man svarar. Frågor kan ge dubbla poäng eller inga poäng alls.
- **Live-topplista** efter varje fråga (eller var N:e), och en prispall på slutet.
- **Deltagarna går med** via QR-kod eller PIN. De kan ladda om sidan eller tappa täckningen utan att förlora sina poäng.
- **Värden** kan ta bort olämpliga namn, stoppa tiden, spela ljudet igen och ladda ner resultatet som CSV. Om värdsidan laddas om kan spelet återupptas.
- **Svarstiden mäts på servern**, så det blir rättvist även för den som har sämre uppkoppling.

## Så används det

| Sida | Vem | Adress |
|---|---|---|
| Storskärm och kontroller | Värden, på datorn kopplad till projektor och högtalare | `https://<din-adress>/host` |
| Svara | Deltagarna, på mobilen | `https://<din-adress>/` (eller QR-koden) |

1. Öppna `/host`, välj ditt quiz i listan och klicka på **Skapa spel**.
2. Deltagarna skannar QR-koden eller går till adressen och skriver in PIN-koden.
3. Tryck **Mellanslag** (eller klicka på *Nästa*) för att gå vidare. En presentationsfjärrkontroll fungerar också.

| Tangent | Gör |
|---|---|
| Mellanslag / → / PageDown | Nästa steg |
| S | Stoppa tiden och visa svaret direkt |
| R | Spela ljudet igen |
| M | Ljud av/på |
| F | Helskärm |

---

## 1. Publicera på Cloudflare

Du behöver ett gratis konto på [cloudflare.com](https://dash.cloudflare.com/sign-up). Välj **ett** av sätten nedan.

### Alternativ A: Cloudflares GitHub-koppling (enklast)

1. Gå till **Workers & Pages → Create → Import a repository** i Cloudflare-panelen.
2. Koppla ditt GitHub-konto och välj repot `livequiz`.
3. Behåll förvalen (byggkommandot kan vara tomt, deploy-kommandot är `npx wrangler deploy`) och klicka **Deploy**.
4. Efter någon minut finns sidan på `https://livequiz.<ditt-konto>.workers.dev`.

Därefter publiceras varje push till `main` automatiskt.

### Alternativ B: GitHub Actions

1. Skapa en API-token i Cloudflare-panelen: **My Profile → API Tokens → Create Token → mallen "Edit Cloudflare Workers"**.
2. Lägg in två secrets i GitHub-repot (**Settings → Secrets and variables → Actions**):
   - `CLOUDFLARE_API_TOKEN`: tokenen
   - `CLOUDFLARE_ACCOUNT_ID`: ditt Account ID (syns till höger på översiktssidan i Cloudflare)
3. Pusha till `main`. Arbetsflödet i `.github/workflows/deploy.yml` kontrollerar koden och publicerar.

### Alternativ C: från din egen dator

```bash
npm install
```

```bash
npx wrangler login
```

```bash
npx wrangler deploy
```

### Egen adress (t.ex. quiz.dindomän.se)

Quizet fungerar under vilken adress som helst. Länkar, WebSockets och QR-koden följer den adress som står i webbläsaren.

**Om domänens DNS ligger hos Cloudflare (enklast):** gå till Workers & Pages → livequiz → Settings → Domains & Routes → Add → Custom domain och skriv till exempel `quiz.dindomän.se`. Cloudflare fixar certifikatet själv.

**Om du har en egen server med nginx:** låt servern skicka vidare allt till workers.dev. Byt ut adresserna och lägg till certifikat, till exempel med certbot:

```nginx
map $http_upgrade $connection_upgrade { default upgrade; '' close; }

server {
    listen 443 ssl;
    server_name quiz.dindomän.se;
    # ssl_certificate och ssl_certificate_key, till exempel från certbot

    location / {
        proxy_pass https://livequiz.DITTNAMN.workers.dev;
        proxy_set_header Host livequiz.DITTNAMN.workers.dev;
        proxy_ssl_server_name on;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;          # WebSockets
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 1h;                           # håll spelets anslutningar öppna
        proxy_buffering off;
    }
}
```

Raderna för WebSockets är nödvändiga. Utan dem kan deltagarna inte ansluta till spelet. Vanliga webbhotell utan egen nginx eller Apache klarar oftast inte att skicka vidare WebSockets. Använd då Cloudflare-varianten ovan.

### Sidorna på ett vanligt webbhotell

Ett vanligt webbhotell kan inte köra själva spelet, men det kan visa sidorna. Spelet körs då på Cloudflare-Workern i bakgrunden, och deltagarna ser bara din adress.

1. Publicera Workern på Cloudflare som ovan och notera adressen, till exempel `https://livequiz.dittnamn.workers.dev`.
2. Bygg filerna till webbhotellet:
   ```bash
   node scripts/webbhotell.mjs https://livequiz.dittnamn.workers.dev
   ```
   Det skapar mappen `webbhotell/` och `livequiz-webbhotell.zip`. Musik i `privat/media/` följer med, så du behöver inte välja filerna på värdsidan.
3. Ladda upp innehållet till webbhotellet, gärna i en egen mapp, till exempel `dindomän.se/quiz/`.
4. Öppna `dindomän.se/quiz/host.html`. QR-koden och adressen på storskärmen pekar då på `dindomän.se/quiz/`.

**Om webbhotellet blockerar WebSocket:** spelet byter då automatiskt till en reserv som går över vanlig `https:`. Händelserna kommer via Server-Sent Events och svaren skickas som vanliga anrop. Det märks inte för deltagarna. Ett quiz med 100 deltagare och 14 frågor kräver ungefär 2 000 anrop, så det ryms gott inom Cloudflares gratisgräns på 100 000 anrop per dag. Testa reserven med `npm run loadtest -- --transport sse`.

**Om sidan inte kan ansluta alls:** många webbhotell skickar en strikt säkerhetsregel (Content-Security-Policy) som bara låter sidan prata med sin egen server. Skriptet lägger därför med en `.htaccess`-fil som ersätter regeln med en som även tillåter din Worker. Det fungerar på webbhotell som kör Apache, vilket de flesta gör. Filen börjar med en punkt och kan vara dold på datorn. Kontrollera att den kommer med vid uppladdningen. Om webbhotellet inte läser `.htaccess` kan du be supporten lägga in regeln i `csp.txt` för din quizmapp.

Det enda som skiljer filerna från dem i `public/` är `config.js`, som talar om var servern finns. Uppdaterar du quizet räcker det att Workern publiceras på nytt. Sidorna på webbhotellet behöver bara laddas upp igen om själva sidorna eller mediefilerna har ändrats.

### Värdlösenord (rekommenderas)

Utan lösenord kan vem som helst som hittar `/host` skapa egna spel. Det påverkar inte ditt spel, men lägg ändå till ett lösenord:
**Workers & Pages → livequiz → Settings → Variables and Secrets → Add**, typ *Secret*, namn `HOST_PASSWORD`.
Från kommandoraden går det också:

```bash
npx wrangler secret put HOST_PASSWORD
```

---

## 2. Skriv ditt quiz

Ett quiz är en JSON-fil. Kopiera [`quiz/example.json`](quiz/example.json), till exempel till `quiz/julquiz.json`, och lägg bilder och ljud i `public/media/`.
När du pushar till `main` publiceras quizet, och det går att välja i listan på värdsidan. Varje `.json`-fil i `quiz/` blir ett eget quiz.

Bra att veta:
- Allt i repot syns för alla som hittar det, även facit. Själva quizsidan visar däremot aldrig svaren för deltagarna förrän frågan är slut.
- Sätt ett **värdlösenord** (se ovan). Annars kan vem som helst öppna `/host`, starta ditt quiz och se svaren.
- Vill du hålla något utanför repot kan du ladda upp en quizfil direkt på värdsidan, och spela musik från din egen dator (se avsnitt 3). Mappen `privat/` skickas aldrig till GitHub.

```json
{
  "title": "Julquiz 2026",
  "settings": { "time": 20, "readTime": 3, "scoreboardEvery": 1 },
  "questions": [
    { "type": "slide", "title": "Runda 1", "text": "Allmänbildning" },

    {
      "type": "choice",
      "question": "Vilken är Sveriges största sjö?",
      "options": ["Vättern", "Vänern", "Mälaren", "Storsjön"],
      "answer": "Vänern"
    },
    {
      "type": "choice",
      "question": "Vilket lands flagga är det här?",
      "image": "flagga.svg",
      "options": ["Norge", "Island", "Finland"],
      "answer": "Island"
    },
    {
      "type": "choice",
      "question": "Vilken låt är det här?",
      "audio": { "src": "lat07.mp3", "start": 42, "duration": 20 },
      "options": ["Dancing Queen", "Waterloo", "Mamma Mia", "SOS"],
      "answer": "Waterloo",
      "time": 30
    },
    {
      "type": "text",
      "question": "Vilken grupp framför låten?",
      "audio": "lat07.mp3",
      "accept": ["ABBA"],
      "points": 2
    }
  ]
}
```

### Fält per fråga

| Fält | Gäller | Beskrivning |
|---|---|---|
| `type` | alla | `"choice"` (flerval), `"text"` (fritext) eller `"slide"` (rubrik eller info). |
| `question` | choice, text | Frågetexten. |
| `options` | choice | 2–6 svarsalternativ. |
| `answer` | choice | Texten på det rätta alternativet. Är flera rätt anger du en lista: `["A", "B"]`. |
| `accept` | text | Lista med godkända svar. Stora och små bokstäver, accenter, skiljetecken och mellanslag spelar ingen roll, och små stavfel godkänns (1 fel från 5 tecken, 2 fel från 10). Stäng av toleransen med `"fuzzy": false`. |
| `title`, `text` | slide | Rubrik och undertext. En slide med bara `image` (ingen `title`) visas som helskärmsbild, till exempel för en mordgåta eller ett facit. |
| `image` | alla | Bild som visas på storskärmen: ett filnamn eller en `https://`-adress. |
| `audio` | alla | Ljud som spelas från värddatorn när frågan startar. Ett filnamn, eller `{ "src": "fil.mp3", "start": 30, "duration": 20, "volume": 0.8 }`, där start och duration anges i sekunder. Medan låten spelas visas en animerad julscen som pulserar i takt med musiken, och det snöar på storskärmen. Scenerna växlar automatiskt mellan julgran, vinylskiva, julkulor och dansande pepparkaksgubbar. Välj en själv med `"scene": "gran"`, `"vinyl"`, `"kulor"` eller `"pepparkakor"`, eller stäng av med `"scene": "ingen"`. |
| `time` | choice, text | Svarstid i sekunder (standard: `settings.time`). |
| `points` | choice, text | Poängfaktor: `1` normal, `2` dubbla poäng, `0` övningsfråga. |
| `scoreboard` | choice, text | `false` hoppar över topplistan efter frågan, till exempel mellan två frågor om samma låt. |
| `music` | choice, text | Bakgrundsmusik medan just den här frågan läses och besvaras, t.ex. `"rudolph.mp3"` eller `{ "src": "rudolph.mp3", "start": 10, "volume": 0.4 }`. Börjar från början (eller `start`) och tonas ut vid facit. Standardvolymen är 35 %. Ersätter `settings.backgroundMusic` för frågan. |

### Inställningar (`settings`)

| Fält | Standard | Beskrivning |
|---|---|---|
| `time` | 20 | Svarstid per fråga i sekunder. |
| `readTime` | 3 | Sekunder som frågan visas innan man kan svara. |
| `scoreboardEvery` | 1 | Visa topplistan efter var N:e fråga (0 = bara på slutet). |
| `autoReveal` | true | Visa svaret direkt när alla anslutna har svarat. |
| `showQuestionOnPhones` | true | Visa frågetexten på mobilerna, inte bara på storskärmen. |
| `maxPlayers` | 300 | Max antal deltagare. |
| `backgroundMusic` | – | Musik som loopar svagt medan deltagarna läser och svarar, t.ex. `{ "src": "lounge.mp3", "volume": 0.35 }`. Den tonas ut vid facit, tystnar på frågor med eget ljud och fortsätter där den slutade nästa gång. |
| `endMusic` | – | Spelas en gång när slutresultatet visas, t.ex. `{ "src": "fanfar.mp3" }`. Tryck **R** för att spela den igen. |

### Kontrollera quizet

```bash
npm run check-quiz
```

Kommandot kontrollerar alla quizfiler i `quiz/`. Det visar fel med frågenummer, räknar frågorna, uppskattar speltiden och kontrollerar att alla musik- och bildfiler finns i `public/media/`.
Samma kontroll körs i GitHub Actions vid varje push, och när du skapar ett spel. Vill du kontrollera en fil utanför repot:

```bash
npm run check-quiz -- privat/mitt-quiz.json privat/media
```

## 3. Musik och bilder

I quizfilen anger du bara filnamnet, till exempel `"audio": "lat07.mp3"`. Filen kan ligga på tre ställen, och värdsidan letar i den här ordningen:

1. **Lokalt på värddatorn.** Klicka på *Välj mapp…* på värdsidan. Filerna spelas direkt från datorn och laddas aldrig upp.
2. **I `public/media/` i repot.** Det är det enklaste: filen publiceras med sidan och hittas automatiskt. Värdsidan hämtar ljudet i förväg, så uppspelningen startar direkt.
3. **En `https://`-adress** till en bild någon annanstans.

Panelen *📁 Media* på värdsidan visar ✓ eller ✗ för varje fil, så att du ser om något saknas.

Tips:
- MP3 fungerar i alla webbläsare. En fil får vara högst 25 MB. Ge filerna neutrala namn som `lat07.mp3`, inte `abba-waterloo.mp3`.
- Kommersiell musik i ett publikt repo kan leda till att rättighetshavare begär att GitHub tar bort filerna. Blir det ett problem kan du göra repot privat eller spela musiken från datorn.
- Bilder visas bara på storskärmen. Mobilerna visar texten "Titta på storskärmen" och svarsknapparna, så att 100 telefoner inte behöver ladda ner bilder över lokalens wifi.
- Om du laddar om värdsidan behöver du välja mediemappen igen. Spelet i sig fortsätter som vanligt.

## 4. Inför quizet: checklista

- [ ] Kör en generalrepetition på plats: värddator, projektor och ljud via HDMI eller högtalarkabel.
- [ ] Klicka en gång på värdsidan innan quizet börjar. Webbläsare spelar inte upp ljud förrän någon har klickat på sidan.
- [ ] Kolla att *📁 Media* visar ✓ för alla filer.
- [ ] Testa mobiltäckning och wifi i lokalen. Trafiken är liten, så mobildata räcker gott. Sätt gärna upp wifi-uppgifterna bredvid QR-koden.
- [ ] Testa med botar (se nedan) mot den publicerade adressen.
- [ ] Stäng av skärmsläckare och strömsparläge på värddatorn.

Om något strular:
- **Värdsidan laddas om eller datorn startas om:** öppna `/host` igen och klicka på **Återuppta spelet**. Spelet och poängen finns kvar.
- **En deltagare laddar om eller tappar täckningen:** mobilen ansluter automatiskt igen och behåller namn och poäng.
- **Någon har ett olämpligt namn:** klicka på namnet i lobbyn för att ta bort personen.

## 5. Utveckling och lasttest

```bash
npm install
```

```bash
npm run dev
```

Sidan finns då på http://localhost:8787 (värdsidan på `/host`). Vill du testa med lösenord lokalt skapar du en fil `.dev.vars` med raden `HOST_PASSWORD=något`.

**Lasttest med 100 simulerade deltagare.** Kommandot skapar ett testspel, spelar igenom det och kontrollerar att alla svar och poäng stämmer:

```bash
npm run loadtest -- --url http://localhost:8787 --players 100
```

Mot den publicerade sidan (lägg till `--password` om du satt ett lösenord):

```bash
npm run loadtest -- --url https://livequiz.<ditt-konto>.workers.dev --players 150
```

Du kan också låta botar gå med i ett spel som du själv styr från värdsidan:

```bash
npm run loadtest -- --url https://livequiz.<ditt-konto>.workers.dev --pin 123456 --players 100
```

Övriga kommandon: `npm run typecheck` kontrollerar TypeScript-koden, och `npm run types` uppdaterar `worker-configuration.d.ts` efter ändringar i `wrangler.jsonc`.

## Hur det fungerar

```
 Mobiler (100+)  ──WebSocket──┐
                              ▼
 Storskärm /host ──WebSocket──► Cloudflare Worker ──► Durable Object "QuizRoom" (ett per PIN)
                                     │                  • håller spelets tillstånd och poäng
                                     │                  • mäter svarstider och styr timers med larm
                                     ▼                  • sparar allt i sin SQLite-lagring
                               public/ (webbsidorna)
```

- `src/index.ts`: Workern. Skapar spel (`POST /api/create`), routar WebSockets (`/ws/<pin>`), ritar QR-koden och serverar webbsidorna.
- `scripts/gen-quizzes.mjs`: bakar in alla filer i `quiz/` i Workern. Wrangler kör det automatiskt vid `dev` och `deploy`.
- `src/room.ts`: spelmotorn, en Durable Object per spel. Den använder Cloudflares hibernation-API, så att objektet kan sova mellan meddelanden utan att anslutningarna bryts. Om WebSocket är blockerat ansluter klienterna i stället med Server-Sent Events (`/sse/<pin>`) och skickar meddelanden med POST (`/send/<pin>`).
- `src/quiz.ts`: quizformatet med validering, poängräkning och rättning av fritextsvar.
- `public/`: deltagarsidan (`index.html`) och värdsidan (`host.html`), i vanlig HTML, CSS och JS utan byggsteg. Julscenerna under musikfrågorna finns i `public/js/scenes.js`. De ritas i SVG, och takten räknas fram ur ljudfilen i förväg, så själva uppspelningen påverkas inte.
- `scripts/`: kontroll av quizfiler och lasttest.

Poängformel: `round(1000 × points × (1 − svarstid / (2 × tid)))` för ett rätt svar, annars 0. Lika poäng ger delad placering.

Exempelmedia (`flagga.svg`, `melodi.mp3` med "Blinka lilla stjärna") är gjorda för det här projektet och fria att använda.

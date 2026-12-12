# Hassala (حصّالة)

A study platform for one child at home. The platform teaches from his own school PDFs, quizzes him, and pays points into a bank ("hassala" is a piggy bank). Only redeeming points opens his devices through the home router. Mom checks progress, approves homework and gives bonuses; she is no longer the teacher or the enforcer.

- **Learn:** upload a school PDF, get short lessons he can read or listen to, each with a bank of questions.
- **Quizzes with levels:** every quiz mixes easy, medium and hard questions, some multiple choice and some written. Written answers are marked by the AI on meaning, not spelling. Harder questions count more. Mom sets the mix and the pass mark.
- **Earn:** a passed quiz earns points. A failed first try still earns a few effort points and sends him to a short revision of what he missed, then back to a fresh quiz. A homework photo that Mom approves earns points too.
- **Streaks and a weekly goal:** a bonus for studying several days in a row, and a weekly target (quizzes passed, study days or points) that Mom chooses.
- **Exam mode:** Mom enters an exam date and the lessons it covers. He gets a daily share of lessons, weakest first, and a daily practice quiz across the whole exam.
- **Redeem:** he spends minutes when he wants. One clock covers all his devices, with pause, a daily free allowance, a cap on the bank and points that expire. Points can also buy rewards Mom defines.
- **Locks:** Mom's lock button, plus scheduled locks for bedtime or school hours. His remaining minutes are always saved.
- **School style:** upload past quizzes and exams for a subject (optional) and the questions are written the way his teachers write them. Without any, Hassala writes its own. Questions of books uploaded earlier can be remade in that style with one button.
- **Mom's side:** today's summary, weak spots, approvals, bonus points, PDF uploads, and a progress report with weekly charts.
- English and Arabic interface. Lessons follow the language of the PDF.

## Run it

Needs Node.js 22.9 or newer, on a computer at home that stays on.

```sh
npm install
npm start          # then open http://127.0.0.1:8787
```

To look around first without ChatGPT, `npm run demo` makes placeholder lessons.

The first page is a two-minute setup: his name and grade, the two PINs, subjects, devices and rules. Everything can be changed later in Settings. Data lives in `data/` (back that folder up).

## Connect ChatGPT (uses a ChatGPT plan, no API key)

Lessons are generated on a parent's ChatGPT plan through OpenAI's [Sign in with ChatGPT](https://developers.openai.com/siwc) flow for open-source apps that run on your own machine.

1. On the computer that runs Hassala, open **http://127.0.0.1:8787** (this exact address, not the LAN one), log in as parent, go to **Settings** and press **Sign in with ChatGPT**.
2. Approve the app in ChatGPT and allow it to use the plan. You come back to Settings, connected.
3. Pick a model if you like, then upload PDFs under **School PDFs**.

Things to know:

- OpenAI only redirects back to `127.0.0.1`, which is why step 1 happens on that machine. For a headless box, forward the port from your laptop first: `ssh -L 8787:127.0.0.1:8787 user@box`.
- Plan usage needs a paid ChatGPT plan, and counts against it. You can set a weekly limit for the app in ChatGPT's settings.
- Only text is supported on this route, so Hassala extracts the text of the PDF itself. A scanned PDF (photos of pages) has no text and is refused.
- The child never chats with ChatGPT and has no ChatGPT account. Lessons are prepared from the PDF when a parent uploads it. The only text of his that reaches the model is a short written quiz answer, sent as quoted text to be marked, with the model told not to follow anything in it. Turn written questions off in Settings to send nothing of his at all.
- This flow was built from OpenAI's published DevKit and is covered by the automated test against a stand-in server. It has not yet been run against a live ChatGPT account, so the first real sign-in is the thing to check.

## Connect the router

Out of the box the router is **simulated**: the app works fully but nothing is really locked. Pick the real one in `.env` (see `.env.example`):

| Adapter | Use it when | How it locks |
| --- | --- | --- |
| `simulated` | Trying things out | Records the state only |
| `webhook` | OpenWrt, a Pi, Home Assistant, anything scriptable | POSTs `block` / `unblock` with the device list to your URL |
| `firewalla` | You have a Firewalla | Pauses and resumes one block rule through the MSP API (not yet tested on real hardware) |

### Finding his devices without typing MAC addresses

In **Settings > His devices**, press **Find devices on the network**. Hassala lists what is on the home network with the maker's name (Sony, Samsung, Apple and so on) and an **Add** button. To spot a TV or PlayStation, search once, switch the device on, and search again: it appears marked **NEW**. The phone or laptop you are holding is marked **This device**. A device using a private (random) address is flagged, because that address changes; turn the feature off for the home Wi-Fi on that device.

This works when Hassala runs on the same network as the devices (not inside a container with its own network, and not on a separate guest network).

Hassala keeps the router in step with the clock every few seconds and retries until a change sticks. Lock with a full firewall block on his devices, not DNS filtering, so a VPN cannot get around it. Also close the usual bypasses: turn off private (random) MAC addresses on his devices, keep the main Wi-Fi password from him, and restrict mobile data on his phone.

## Mom's phone

On home Wi-Fi she opens `http://<computer's address>:8787`. From work, the simplest safe option is a private network such as Tailscale on her phone and the home computer. Do not expose the port to the internet directly.

## Left out on purpose

- **Idle detection:** pausing the clock by itself when he redeems minutes and then walks away. It needs traffic data from the real router, so it waits until one is connected. He can pause by hand.
- **Placement quiz:** lessons come from his current school PDFs, so they already start at his class level.

## Test

```sh
npm test
```

Runs the whole loop (setup, ChatGPT sign-in, PDF to lesson, past papers as question style, levelled quiz with written answers, revision, points, goals, redeem, pause, locks and schedules, exam mode, rewards, expiry, report, device scan) against a stand-in ChatGPT and a stand-in router.

## Licence

MIT

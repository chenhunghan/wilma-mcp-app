/**
 * What the fake Wilma shows about two children, and one file on another site
 * that a bulletin links to. The people are made up; the pages have the parts
 * @wilm-ai/wilma-client reads. Messages, sign-ups and applications are
 * remembered, since the client reads Wilma again after sending.
 */
import { finnishDateString } from "@wilm-ai/wilma-client/core";
import { FINNISH_FORMS, FINNISH_HEAD, FINNISH_ROWS, FORMS, HEAD, HELSINKI, LEAVE_ID, ROWS, leavePage, listPage, table, type FormPage } from "../../test/support/application-pages.js";

/** Another site, as a school's file service is */
export const FILES_HOST = "files.example.fi";
/** A name the test's DNS gives the address of a home router */
export const ROUTER_HOST = "router.example.fi";

export const AINO = "101";
export const EETU = "102";
const CHILDREN = [
  { name: "Virtanen Aino", type: "guardian", slug: `/!${AINO}` },
  { name: "Virtanen Eetu", type: "guardian", slug: `/!${EETU}` },
];

const PDF = "%PDF-1.4 fake: Ä€";
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 255]);
const FORMKEY = "page-key";

/** Days from today in Finland: YYYY-MM-DD */
export function day(offset: number): string {
  const date = new Date(`${finnishDateString()}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
const finnish = (iso: string) => iso.split("-").reverse().map(Number).join(".");
/** Wilma's day numbers: 46302 is 7 October 2026 */
const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000 + 25569;

const TEACHER = { TeacherName: "Korhonen Sari", TeacherCode: "KOR" };

export class FakeSchool {
  /** Forms the client sent, as Wilma got them */
  readonly sent: { path: string; fields: [string, string][] }[] = [];
  private outbox: { id: number; subject: string }[] = [{ id: 700, subject: "Kiitos" }];
  private replies: string[] = ["<p>Kyllä, eväät mukaan.</p>"];
  private chosen: string | null = null;
  private declined = false;
  /** Whose school doesn't show "Applications and decisions" */
  withoutApplications: string | null = EETU;
  /** The language of "Applications and decisions" and its form, which has a number of its own in each */
  applicationsInFinnish = false;
  /** Children whose application for leave waits for a decision */
  private leave: string[] = [];

  /** The other site: signed-out, so a Wilma cookie here is a leak */
  static files(request: Request): Response {
    const { pathname } = new URL(request.url);
    if (request.headers.has("cookie")) return new Response("Got a cookie", { status: 400 });
    switch (pathname) {
      case "/menu":
        // Raw UTF-8 in Location, as real servers send it
        return new Response(null, { status: 302, headers: { Location: Buffer.from("/ruokalista-kevät.pdf").toString("latin1") } });
      case "/ruokalista-kev%C3%A4t.pdf":
        return new Response(PDF, { headers: { "Content-Type": "application/pdf" } });
      case "/terms.csv":
        return new Response("viikko;ruoka\n1;hernekeitto ä\n", { headers: { "Content-Type": "text/csv; charset=utf-8" } });
      case "/page":
        return html("<h1>Not a file</h1>");
      case "/big.zip":
        return new Response(new Uint8Array(11 * 1024 * 1024), { headers: { "Content-Type": "application/zip" } });
      default:
        return new Response("Not found", { status: 404 });
    }
  }

  /** One page for a signed-in guardian; null when Wilma has no such page. */
  async page(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    const [, child = "", path = "/"] = /^(?:\/!(\d+))?(\/.*)$/.exec(url.pathname) ?? [];
    const route = `${request.method} ${path}`;
    if (request.method === "POST") {
      const fields = [...new URLSearchParams(await request.text())];
      this.sent.push({ path: url.pathname, fields });
      const form = Object.fromEntries(fields);
      if (form.formkey !== FORMKEY) return new Response("Bad form key", { status: 403 });
      return this.submit(path, form, child);
    }
    const api = /^GET \/api\/v1\/schedules\/timetable$/.test(route);
    if (api) return Response.json({ statusCode: 200, payload: timetable(url.searchParams.get("startdate")!, url.searchParams.get("enddate")!) });
    const message = /^\/messages\/(\d+)$/.exec(path)?.[1];
    if (message) return this.message(Number(message), child, url.searchParams.get("format") === "json");
    switch (path) {
      case "/api/v1/accounts/me/roles":
        return Response.json({ statusCode: 200, payload: [{ name: "Virtanen Liisa", type: "passwd", primaryUsrId: 1 }, ...CHILDREN] });
      case "/":
        return html(frontPage(child));
      case "/overview":
        return Response.json(overview(child));
      case "/messages":
        return html("<h1>Viestit</h1>");
      case "/messages/list":
        return Response.json({
          Messages: [
            { Id: 601, Subject: "Retki  perjantaina", TimeStamp: `${day(-1)} 14:05`, Sender: "Korhonen Sari (KOR)", Status: 1, Replies: 1 },
            { Id: 602, Subject: "Pakettitarjous äiti & isä", TimeStamp: `${day(-3)} 08:00`, Sender: "Rehtori Mäkinen", Status: 0 },
          ],
        });
      case "/messages/list/archive":
      case "/messages/list/drafts":
        return Response.json({ Messages: [] });
      case "/messages/list/outbox":
        return Response.json({ Messages: this.outbox.map((m) => ({ Id: m.id, Subject: m.subject, TimeStamp: `${day(-2)} 09:00`, Sender: "Virtanen Liisa" })) });
      case "/messages/list/appointments":
        return Response.json({
          Messages: [{ Id: 603, Subject: "Vanhempainvartit", TimeStamp: `${day(-4)} 12:00`, Sender: "Korhonen Sari", Status: 0, IsEvent: true, ...(this.chosen && { Applying: { Status: "Applied", ExtraInfo: `${finnish(day(10))} klo 14:00` } }) }],
        });
      case "/messages/recipients":
        return html(RECIPIENTS.replaceAll("{child}", child));
      case "/messages/compose":
        return html(composeForm(url.searchParams, child));
      case "/news":
        // Some cities' Wilmas don't show bulletins to a guardian
        return child === EETU ? new Response("Ei oikeuksia", { status: 403 }) : html(newsList());
      case "/news/501":
        return html(newsItem());
      case "/news/502":
        return Response.json({ Title: "Kysely", Author: "Rehtori Mäkinen", Published: `${day(-8)} 10:00`, Content: '<p>Vastaa <a href="https://files.example.fi/page">kyselyyn</a>.</p>' });
      case "/news/501/attachment/letter.pdf":
        return new Response(PDF, { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename*=UTF-8''kev%C3%A4tkirje.pdf` } });
      case "/news/501/attachment/logo.png":
        return new Response(PNG, { headers: { "Content-Type": "image/png" } });
      case "/news/501/moved":
        return new Response(null, { status: 302, headers: { Location: `https://${FILES_HOST}/terms.csv` } });
      case "/exams/calendar":
        return html(`<div class="table-responsive margin-bottom"><table class="table-grey"><tr><td>To ${finnish(day(6))} Klo 08:30</td><td>Koe 3: MA_4B Matematiikka</td></tr>
<tr><th>Opettaja</th><td><a class="profile-link" href="/profiles/5">Korhonen Sari (KOR)</a></td></tr><tr><th>Lisätiedot</th><td>Murtoluvut s. 40-52</td></tr></table></div>`);
      case "/exams/calendar/past":
        return html(`<main><table id="examtable"><tr><th>Nähty</th><th>Pvm</th><th>Opettaja</th><th>Koe</th><th>Lisätiedot</th><th>Arvosana</th><th>Sanallinen arvio</th></tr>
<tr><td></td><td>${finnish(day(-20))}</td><td><a class="profile-link" title="Korhonen Sari">KOR</a></td><td>Verbikoe 4 : RUB1_ Ruotsin kieli RUB1_91 : Ruotsin kieli</td><td>Sanasto</td><td>9½</td><td>Hienoa!</td></tr></table></main>`);
      case "/attendance/view":
        return html(`<table><tr><td class="at-tp1">P</td><td>Sairauspoissaolo</td></tr></table>
<table><thead><tr><th>Pvm</th><th></th><th colspan="3">8</th><th colspan="3">9</th></tr></thead><tbody>
<tr><td>Ma</td><td>${finnish(day(-1))}</td><td colspan="3" class="at-tp1" title="MA_4B; Sairauspoissaolo; Kuumetta /Korhonen Sari">KOR</td><td colspan="3" class="at-tp-other" title="AI_4B; Hyvä työ /Laine Pekka"><small>Hyvä</small></td></tr>
<tr><td>Ma</td><td>${finnish(day(0))}</td><td colspan="3" class="at-tp1" title="MA_4B; Sairauspoissaolo /Korhonen Sari">KOR</td><td colspan="3"></td></tr></tbody></table>`);
      case "/attendance/report":
        // Eetu's school doesn't take reports here
        return child === EETU ? html("<h1>Tuntimerkinnät</h1>") : html(ABSENCE.replaceAll("{child}", child));
      case "/decisions":
        return child === this.withoutApplications ? new Response("Ei oikeuksia", { status: 403 }) : whole(this.applications(child));
      case `/forms/${this.leaveId}/new`:
        return whole(this.leaveForm({ child }));
      case "/gradebook":
        return html(`<table><tbody><tr class="level1"><td>Matematiikka</td><td>9</td><td>2</td><td></td></tr>
<tr class="level2"><td>MA_1 Luvut ja laskut</td><td>9+</td><td>1</td><td>${finnish(day(-40))}</td></tr></tbody></table>`);
      case "/printouts":
        return html(`<a href="/!${child}/printouts/7.pdf">Lukuvuosi&shy;todistus</a>`);
      case "/printouts/7.pdf":
        return new Response(PDF, { headers: { "Content-Type": "application/pdf" } });
      default:
        return null;
    }
  }

  private message(id: number, child: string, json: boolean): Response | null {
    if (id === 603) {
      const slot = (EventID: number, hour: number, extra: object) => ({
        EventID,
        Start: `${day(10)} ${hour}:00`,
        End: `${day(10)} ${hour}:15`,
        EnrollStart: `${day(-5)} 08:00`,
        EnrollEnd: `${day(8)} 23:59`,
        CancelDate: `${day(8)} 23:59`,
        Info: "Luokka 12",
        Subject: "Vartti",
        MaxPeople: 1,
        PeopleCount: 0,
        State: this.chosen === String(EventID) ? "selected-cancellable" : "available",
        CanDismissEvent: true,
        IsDismissed: this.declined,
        ...extra,
      });
      if (!json) return html(`<form><input type="hidden" name="formkey" value="${FORMKEY}"></form>`);
      return thread(id, "Vanhempainvartit", "<p>Valitse aika.</p>", [], {
        IsEvent: true,
        EventData: JSON.stringify({ MustApply: true, Events: [slot(31, 14, {}), slot(32, 15, { State: "full", PeopleCount: 1 })] }),
      });
    }
    if (id === 602) {
      if (!json) return html(`<h1>Tarjous</h1><a href="/!${child}/messages/compose?replyid=602">Vastaa viestin lähettäjälle</a>`);
      return thread(id, "Pakettitarjous äiti & isä", "<p>Hei!<br>Nähdään &amp; kuullaan <b>pian</b>.</p>", []);
    }
    if (id === 601) {
      if (!json) {
        return html(`<form id="quickreply-form" action="/!${child}/messages/collatedreply/601" method="post"><input type="hidden" name="formkey" value="${FORMKEY}">
<input type="hidden" name="wysiwyg" value="ckeditor"><textarea name="bodytext"></textarea><button type="submit" name="quickbtn" value="1">Lähetä vastaus</button></form>`);
      }
      return thread(id, "Retki perjantaina", "<p>Lähdemme klo 9.</p><ul><li>eväät</li><li>sadevaatteet</li></ul>", this.replies, { AllowCollatedReply: true });
    }
    // One that breaks, for how an error reads
    return id === 666 ? new Response("Virhe", { status: 500 }) : null;
  }

  private get leaveId() {
    return this.applicationsInFinnish ? HELSINKI.finnishId : HELSINKI.id;
  }

  private leaveForm(page: FormPage): string {
    return leavePage({ id: this.leaveId, fields: HELSINKI.fields, finnish: this.applicationsInFinnish, ...page });
  }

  private applications(child: string): string {
    const [names, head, rows] = this.applicationsInFinnish ? [FINNISH_FORMS, FINNISH_HEAD, FINNISH_ROWS] : [FORMS, HEAD, ROWS];
    const forms = names.map(([id, name]): [string, string] => [id === LEAVE_ID ? this.leaveId : id, name]);
    const name = forms.find(([id]) => id === this.leaveId)![1];
    const waiting = this.leave.filter((c) => c === child).map(() => ["Kalevan koulu", `A1 ${name}`, finnish(day(0)), "", "", ""]);
    return listPage({ child, finnish: this.applicationsInFinnish, forms, body: table([...waiting, ...rows], head) });
  }

  private submit(path: string, form: Record<string, string>, child: string): Response {
    if (path.startsWith("/messages/collatedreply/")) this.replies.push(form.bodytext);
    else if (path === "/messages/compose") this.outbox.push({ id: 701 + this.outbox.length, subject: form.Subject });
    else if (path === "/attendance/savereport") return html(`<div class="alert-success">Poissaoloilmoitus tallennettu.</div>`);
    else if (path === `/forms/${this.leaveId}/new`) {
      this.leave.push(child);
      const [first, last, reason] = HELSINKI.fields.map((name) => form[name]);
      return whole(this.leaveForm({ child, editid: "777", first, last, reason: reason.replace(/&/g, "&amp;").replace(/</g, "&lt;") }));
    } else if (/^\/messages\/apply\/?$/.test(path)) {
      if (form.action === "apply") this.chosen = form.apptId;
      if (form.action === "cancel") this.chosen = null;
      if (form.action === "dismiss") this.declined = true;
      if (form.action === "canceldismiss") this.declined = false;
      return Response.json({ resultmessage: { message: "Tallennettu", problem: "" } });
    } else return new Response("Not found", { status: 404 });
    return new Response(null, { status: 303, headers: { Location: "/messages" } });
  }
}

function thread(Id: number, Subject: string, ContentHtml: string, replies: string[], extra: object = {}): Response {
  return Response.json({
    messages: [
      {
        Id,
        Subject,
        TimeStamp: `${day(-1)} 14:05`,
        Folder: "inbox",
        SenderId: 456,
        SenderType: 1,
        Sender: "Korhonen Sari (KOR)",
        Recipients: ["Virtanen Aino", "Virtanen Eetu"],
        ContentHtml,
        AllowReply: true,
        ReplyList: replies.map((r, i) => ({ Id: 800 + i, TimeStamp: `${day(0)} 0${i}:10`, Sender: i ? "Virtanen Liisa" : "Laine Pekka", ContentHtml: r })),
        ...extra,
      },
    ],
  });
}

function overview(child: string) {
  return {
    Schedule: [],
    Groups: [
      {
        CourseName: "Matematiikka",
        CourseCode: "MA_4B",
        Teachers: [TEACHER],
        Exams: [{ Id: 41, Date: finnish(day(6)), Caption: "Koe 3", Topic: "Murtoluvut s. 40-52" }],
        Homework: [{ Date: day(-1), Homework: `s. 42 teht. 1–4 (${child})` }],
      },
    ],
    Exams: [{ ExamId: 40, Date: finnish(day(-9)), Name: "Koe 2", CourseTitle: "Matematiikka", Course: "MA_4B 4B", Grade: "8½", Info: "Hyvin meni", Teachers: [TEACHER] }],
  };
}

/** The same lessons every weekday, but one day starts late. */
function timetable(from: string, to: string) {
  const dates: string[] = [];
  for (const d = new Date(`${from}T12:00:00Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) {
    if (d.getUTCDay() % 6) dates.push(d.toISOString().slice(0, 10));
  }
  const lesson = (id: number, startAt: string, endsAt: string, code: string, courseName: string, lastname: string, firstname: string, on: string[]) => ({
    startAt,
    endsAt,
    dates: on,
    modules: [{ id, caption: `${code}_4B ${courseName}`, courseName, teachers: [{ lastname, firstname, abbreviation: lastname.slice(0, 3).toUpperCase() }], rooms: [{ abbreviation: "A12" }] }],
  });
  return [
    lesson(1, "08:15:00", "09:00:00", "MA", "Matematiikka", "Korhonen", "Sari", dates.filter((d) => new Date(d).getUTCDate() % 7)),
    lesson(2, "10:15:00", "11:45:00", "AI", "Äidinkieli", "Laine", "Pekka", dates),
  ];
}

const frontPage = (child: string) => `<div class="panel"><div class="panel-body"><h2>Huollettavasi tiedot</h2>
<div class="margin-bottom-inline"><strong>Nimi:</strong><br>${child === AINO ? "Virtanen Aino" : "Virtanen Eetu"}</div>
<div class="margin-bottom-inline"><strong>Luokka:</strong><br>${child === AINO ? "4B" : "2A"}</div>
<div class="margin-bottom-inline"><strong>Luokanvalvoja:</strong><br>Korhonen Sari <a href="/!${child}/messages/compose?r_teacher=456">Viesti</a></div>
<div class="margin-top"><a href="/!${child}/messages/compose?r_ownteachers=${child}&showrecipients=1&collatedreplies=1">Viesti kaikille opettajille</a></div></div></div>
<form id="logout-form" action="/logout" method="post"><input type="hidden" name="formkey" value="logout-key"></form>`;

const RECIPIENTS = `<ul class="nav nav-tabs"><li><a href="#common" data-toggle="tab">Yhteiset</a></li><li><a href="#s1" data-toggle="tab">Kalevan koulu</a></li></ul>
<div class="tab-pane" id="common"><div class="panel"><div class="panel-title">Omat opettajat</div>
<button class="recipient-block" data-source="/!{child}/messages/compose?r_ownteachers={child}">Kaikki</button>
<button class="recipient-block" data-source="/!{child}/messages/compose?r_teacher=456">Korhonen Sari (KOR)</button>
<button class="recipient-block" data-source="/!{child}/messages/compose?r_teacher=457">Laine Pekka (LAI)</button></div></div>
<div class="tab-pane" id="s1"><div class="panel"><div class="panel-title">Henkilökunta</div>
<button class="recipient-block" data-source="/!{child}/messages/compose?r_personnel=5">Rehtori Mäkinen</button><button class="recipient-block" disabled>Poissa Paavo</button></div></div>`;

const NAMES: Record<string, string> = { "456": "Korhonen Sari (KOR)", "457": "Laine Pekka (LAI)" };

function composeForm(query: URLSearchParams, child: string): string {
  const to = query.has("replyid") ? ["456"] : query.getAll("r_teacher");
  return `<form action="/!${child}/messages/compose" method="post"><input type="hidden" name="formkey" value="${FORMKEY}"><input type="hidden" name="wysiwyg" value="ckeditor">
${to.map((id) => `<div class="recipient-item"><span>${NAMES[id]}</span><input type="hidden" name="r_teacher" value="${id}"></div>`).join("")}
<input type="text" name="Subject" value="${query.has("replyid") ? "VS: Pakettitarjous äiti &amp; isä" : ""}"><textarea name="BodyText"></textarea>
${to.length > 1 ? '<input type="checkbox" name="CollatedReplies" value="1" checked>' : ""}
<button type="submit" name="draftbtn" value="1">Tallenna luonnos</button><button type="submit" name="addsavebtn" value="1">Lähetä viesti</button></form>`;
}

const ABSENCE = `<div class="panel-body"><h2>Poissaolon ajankohta: Tänään</h2><p>Ilmoita poissaolosta ennen koulupäivän alkua.</p>
<form action="/!{child}/attendance/savereport" method="post"><input type="hidden" name="formkey" value="${FORMKEY}"><input type="hidden" name="reportdate" value="${dayNumber(day(0))}">
<select name="type"><option value="0">---</option><option value="83">Terveydellinen syy</option><option value="84">Muu syy</option></select>
<input type="text" name="text"><button type="submit" name="savebtn" value="1">Tallenna</button></form></div>`;

const newsList = () => `<div class="left"><h2 class="no-border">${finnish(day(-2))}</h2>
<div class="well"><h3><a href="/news/501">Kevään retki &amp; ruokalista</a></h3><p class="sub-text">Kaikille</p><p class="small"><a class="profile-link" title="Mäkinen Matti">MÄK</a></p></div></div>
<div class="panel-body"><h2>Pysyvät tiedotteet</h2><a href="/news/502">Kysely</a></div><div class="panel-body"><h2>Vanhat tiedotteet</h2><a href="/news/503">Syksyn aikataulu</a></div>`;

const newsItem = () => `<title>Kevään retki &amp; ruokalista - Wilma</title><p>Julkaistu ${finnish(day(-2))} <a class="profile-link" title="Mäkinen Matti">MÄK</a></p>
<div id="news-content"><p>Hei kotiväki,<br>tässä <a href="/news/501/attachment/letter.pdf">kirje</a>.</p>
<ul><li><a href="/news/501/attachment/logo.png">Logo</a></li><li><a href="/news/501/moved">Lukukaudet</a></li><li><a href="http://${FILES_HOST}/menu">Ruokalista</a></li>
<li><a href="https://${FILES_HOST}/page">Koulun sivu</a></li><li><a href="https://${FILES_HOST}/gone.pdf">Poistettu</a></li><li><a href="https://${FILES_HOST}/big.zip">Kuvat</a></li>
<li><a href="http://${ROUTER_HOST}/admin.txt">Reititin</a></li></ul></div>`;

const whole = (page: string) => new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8" } });

function html(body: string): Response {
  return new Response(`<!doctype html><html><body>${body}</body></html>`, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

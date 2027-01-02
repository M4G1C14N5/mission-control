import { cookies, headers } from "next/headers";
import Link from "next/link";
import { CopyCommand } from "@/components/copy-command";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Edit, Item, NewPassword, Press, ShowTab, SignIn, Switch } from "@/components/settings-controls";
import { installCommand, showSecret } from "@/lib/agent-install";
import { approverId } from "@/lib/mission-service";
import { prisma } from "@/lib/prisma";
import { hasPassword, validSession } from "@/lib/settings";
import { SESSION_COOKIE, loadSettingsPage, type Setting } from "@/lib/settings-page";
import { signOutAction } from "./actions";

export const dynamic = "force-dynamic";

const lead = "mt-1 mb-4 max-w-prose text-ink-2";
const h2 = "text-[1.75rem] leading-tight font-bold tracking-tight";
const h3 = "mt-8 mb-1 text-xl font-bold";
// Said with a value that this page did not set.
const source = (s: Setting) => (s.from === "env" ? " Comes from the .env file." : "");
const CLEAR = "Leave it empty to go back to the .env file.";

// What an install needs to run, on one page. Anybody who can open Mission Control can look; changing asks for the settings password.
export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ s?: string }> }) {
  const [d, has, can, owner, h] = await Promise.all([
    loadSettingsPage(),
    hasPassword(prisma).catch(() => true),
    cookies().then((c) => validSession(prisma, c.get(SESSION_COOKIE)?.value)).catch(() => false),
    approverId(prisma).catch(() => ""),
    headers(),
  ]);
  const { get } = d;
  const paused = get("MC_STARTS_PAUSED").value === "1";
  const cap = get("DISPATCH_DAILY_CAP").value || "10";
  const reactions = get("MC_REACTIONS_OFF").value !== "1";
  const token = get("DISCORD_BOT_TOKEN");
  const account = get("MC_OWNER_DISCORD_ID");
  const address = get("MC_PUBLIC_URL");
  const connected = d.lanes.filter((l) => l.where && l.on).length;
  const live = d.boxes.filter((b) => !b.old).length;
  const SECTIONS = [
    { id: "general", name: "General", note: "Name, address, time zone" },
    { id: "discord", name: "Discord", note: connected ? `${connected} ${connected === 1 ? "channel" : "channels"}` : "Not connected" },
    { id: "boxes", name: "Agent boxes", note: live ? `${live} connected` : d.seenWithoutName ? "1 connected" : "None connected" },
    { id: "collectors", name: "Collectors", note: d.silent ? "Nothing reports in" : d.trouble ? `${d.trouble} ${d.trouble === 1 ? "has" : "have"} a problem` : d.collectors.length ? "All working" : "None yet", warn: d.trouble > 0 },
    { id: "starts", name: "Starting agents", note: paused ? "Turned off" : `${cap} a day for each agent`, warn: paused },
    { id: "update", name: "Backup and update", note: `Version ${d.version}` },
  ];
  const asked = (await searchParams).s;
  const at = SECTIONS.find((x) => x.id === asked)?.id ?? "general";
  const url = address.value || `${(h.get("x-forwarded-proto") || "http").split(",")[0].trim()}://${h.get("x-forwarded-host") || h.get("host")}`;
  const shown = showSecret();
  return (
    <div data-fit className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] md:grid-cols-[17rem_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)]">
      <AutoRefresh interval={10000} />
      <nav aria-label="Settings" className="relative flex gap-1 overflow-x-auto border-b border-line px-3 py-2 [scrollbar-width:none] md:block md:space-y-0.5 md:overflow-y-auto md:border-r md:border-b-0 md:py-4.5">
        <h1 className="px-2.5 pt-1 pb-3.5 text-[1.75rem] leading-tight font-bold tracking-tight max-md:sr-only">Settings</h1>
        {SECTIONS.map((x) => (
          <Link key={x.id} id={`s-${x.id}`} href={`/settings?s=${x.id}`} prefetch={false} scroll={false} aria-current={x.id === at ? "page" : undefined} className={`flex min-h-11 flex-none flex-col items-start justify-center rounded-xl px-3 py-2 whitespace-nowrap focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent md:min-h-14 md:whitespace-normal ${x.id === at ? "bg-done" : "hover:bg-field"}`}>
            <b className="font-semibold">{x.name}{x.warn ? <span className="ml-1.5 inline-block h-2.5 w-2.5 rounded-full bg-you md:hidden" aria-hidden="true" /> : null}</b>
            <span className={`text-sm max-md:sr-only ${x.warn ? "rounded-md bg-you px-1.5 text-you-ink" : "text-ink-2"}`}>{x.note}</span>
          </Link>
        ))}
      </nav>
      <ShowTab id={`s-${at}`} />
      <div className="relative min-h-0 overflow-y-auto px-4 pt-4.5 pb-10 [scrollbar-width:thin] md:px-10 md:pt-7 [&>*]:max-w-[46rem]">
        {can ? null : <SignIn first={!has} />}
        {at === "general" ? (
          <section>
            <h2 className={h2}>General</h2><p className={lead}>How Mission Control introduces itself.</p>
            <Edit k="MC_NAME" name="Name" value={get("MC_NAME").value} shown={`${get("MC_NAME").value || "Mission Control"}${get("MC_NAME").from === "env" ? " (from the .env file)" : ""}`} hint="Shown at the top of every page." clear="Empty is Mission Control." can={can} />
            <Edit k="MC_PUBLIC_URL" name="Address" value={address.value} shown={address.value ? `${address.value}${address.from === "env" ? " (from the .env file)" : ""}` : `Not set, so links in Discord lead to the address the agent box uses`} hint="Where you open it in a browser. Links in Discord use it." clear={CLEAR} can={can} />
            <Edit k="MC_TIMEZONE" kind="zone" name="Time zone" value={get("MC_TIMEZONE").value} shown={d.timeZone.replace(/_/g, " ")} hint="For times on these pages and for what counts as a day, here and on the agent boxes. For example America/New_York." clear="Empty goes back to what each was installed with." can={can} />
            <Edit k="MC_OWNER_NAME" name="Your name" value={get("MC_OWNER_NAME").value} shown={`${get("MC_OWNER_NAME").value || "Not set here"}${owner ? `. You approve as ${owner}.` : ""}`} hint="Agents call you this in their tasks." clear={CLEAR} can={can} />
            {can ? <><NewPassword /><form action={signOutAction} className="pt-3"><button type="submit" className="min-h-11 rounded-md font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">Sign out of the settings</button></form></> : null}
          </section>
        ) : at === "discord" ? (
          <section>
            <h2 className={h2}>Discord</h2><p className={lead}>Agents tell you things here, and you can approve a task by reacting to its message. Everything is also in Activity on the board, so this is optional.</p>
            <h3 className="mb-1 text-xl font-bold">Channels</h3>
            {d.lanes.map((l) => (
              <Edit key={l.id} k={l.id} kind="lane" name={l.name} value={l.from === "settings" ? l.channel : ""} can={can} clear={CLEAR}
                shown={<>{l.what}.<br />{l.where ? `${l.where}${l.from === "env" ? ", from the .env file" : ""}.` : "Nothing is posted until you choose a channel."}</>}
                hint="A webhook address (Channel settings, Integrations, Webhooks, Copy webhook URL), or the ID of a channel your bot can post in."
                side={l.where ? <>{can ? <Press act="test" name={l.id} label={`Send a test to ${l.name}`}>Send a test</Press> : null}<Switch what="MC_LANES_OFF" name={l.id} label={`Post to ${l.name}`} on={l.on} can={can} /></> : undefined} />
            ))}
            <h3 className={h3}>Bot</h3>
            <p className="mb-1 max-w-prose text-ink-2">Only needed to approve by reaction, or to post without webhooks.</p>
            <Edit k="DISCORD_BOT_TOKEN" kind="secret" name="Bot token" value="" shown={token.saved ? `Saved.${source(token)} It is never shown again, only replaced.` : "Not set here"} hint="From discord.com/developers: your application, Bot, Reset Token. It is stored encrypted." clear={CLEAR} can={can} />
            <Edit k="MC_OWNER_DISCORD_ID" name="Your Discord account" value={account.value} shown={account.value ? `${account.value}. Only reactions from this account count.` : "Not set here. Reactions only count from the account you enter."} hint="Your user ID. In Discord, turn on Developer Mode, right-click your name and choose Copy User ID." clear={CLEAR} can={can} />
          </section>
        ) : at === "boxes" ? (
          <section>
            <h2 className={h2}>Agent boxes</h2><p className={lead}>The machines your agents run on.</p>
            {d.boxes.map((b) => <Item key={b.host} name={b.host} warn={b.old || b.update} side={b.old && can ? <Press act="forget" name={b.host} label={`Forget ${b.host}`}>Forget it</Press> : undefined}>{b.lines.join(" ")}</Item>)}
            {d.seenWithoutName ? <Item name="A box reports in">Run mc update there to see its name here.</Item> : null}
            {!d.boxes.length && !d.seenWithoutName ? <p>No box has reported in yet.</p> : null}
            <h3 className={h3}>Add a box</h3>
            <p className="text-ink-2">Run this on the new machine, as the user your agents run as.{shown ? "" : " Put your own INTERNAL_API_SECRET in it."}</p>
            <CopyCommand text={installCommand({ url, secret: shown ? process.env.INTERNAL_API_SECRET || "" : "<INTERNAL_API_SECRET>", owner: process.env.MC_OWNER_ID || null })} label="the install command" />
            <p className="text-ink-2">It shows up here by itself after about a minute.</p>
            <p className="mt-2"><Link href="/setup?step=2" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">Open the step by step guide</Link></p>
          </section>
        ) : at === "collectors" ? (
          <section>
            <h2 className={h2}>Collectors</h2><p className={lead}>They watch your agents and services, so nobody has to report by hand.</p>
            {d.silent ? <Item warn name="The watcher stopped reporting">Last heard from {d.silent}. Run mc doctor on the agent box.</Item> : null}
            {d.collectors.map((c) => (
              <Item key={c.id} name={c.name} warn={Boolean(c.trouble) && !d.silent} side={<Switch what="MC_COLLECTORS_OFF" name={c.id} label={c.name} on={c.on} can={can && c.id !== "dispatcher"} />}>
                {c.trouble && !d.silent ? c.trouble : `${c.what.replace(/\.$/, "")}. ${c.on ? `Seen ${c.seen}.` : "Turned off, so this is not watched."}`}
              </Item>
            ))}
            {d.collectors.length ? <p className="mt-4 text-sm text-ink-2">A change works within about 15 seconds. Which collectors a box has is set there, in MC_COLLECTORS.</p> : <p>None yet. They come with the first agent box.</p>}
          </section>
        ) : at === "starts" ? (
          <section>
            <h2 className={h2}>Starting agents</h2><p className={lead}>When an agent may begin work without you.</p>
            <Item name="Agents start on their own" side={<Switch what="MC_STARTS_PAUSED" label="Agents start on their own" on={!paused} can={can} />}>Turn this off to hold everything. Running tasks go on.</Item>
            <Edit k="DISPATCH_DAILY_CAP" kind="number" name="Most starts in a day" value={get("DISPATCH_DAILY_CAP").value} shown={`${cap} for each agent. The rest waits for the next day.`} hint="From 1 to 999." clear="Empty goes back to what the agent box was installed with, normally 10." can={can} />
            <Item name="Approve from Discord" side={<Switch what="MC_REACTIONS_OFF" label="Approve from Discord" on={reactions} can={can} />}>React to the message instead of opening the board. Needs the bot and your account under Discord.</Item>
            <Item name="You are asked first">When one agent gives work to another that needs approval, the task waits under Needs you. This is always on.</Item>
          </section>
        ) : (
          <section>
            <h2 className={h2}>Backup and update</h2><p className={lead}>The database is backed up before every update.</p>
            <Item name="Version">{d.version}{d.build ? ` (build ${d.build})` : ""}. <a href="https://github.com/M4G1C14N5/mission-control/blob/main/CHANGELOG.md" target="_blank" rel="noreferrer" className="underline underline-offset-4">What changed</a></Item>
            <h3 className={h3}>Update</h3>
            <p className="text-ink-2">Run this on each machine that has Mission Control or its agents. Backups go to the backups folder next to the compose file.</p>
            <CopyCommand text="mc update" label="the update command" />
            <h3 className={h3}>Back up now</h3>
            <p className="text-ink-2">Run this on the hosting box, in the folder with the compose file.</p>
            <CopyCommand text={'mkdir -p backups && docker compose exec -T db pg_dump -U mc mission_control | gzip > "backups/mission-control-$(date +%Y%m%d-%H%M%S).sql.gz"'} label="the backup command" />
          </section>
        )}
      </div>
    </div>
  );
}

// Package a candidate and exercise it with the same WebKit as the app.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { webkit } from "@playwright/test";

const [run, site, mode] = process.argv.slice(2);
assert(!mode || mode === "--story", "Use verify for a refresh or verify --story for an intentional walkthrough change");
const editingStory = mode === "--story";
const before = run + "/website";
const after = run + "/candidate";
const raw = run + "/raw";
const review = run + "/review";
const flows = ["lead", "board", "plugin", "checks", "search"];
for (const flow of flows) {
  assert(readdirSync(raw).includes(flow + ".complete"), "Missing or interrupted take. Recapture " + flow);
}
for (const dir of [after + "/captures", review]) mkdirSync(dir, { recursive: true });
for (const file of ["index.html", "style.css", "icon.png", "foundry.webp"]) {
  if (!editingStory || file.endsWith(".png") || file.endsWith(".webp"))
    assert(readFileSync(site + "/" + file).equals(readFileSync(before + "/" + file)), "Unexpected site change: " + file);
  copyFileSync(site + "/" + file, after + "/" + file);
}
copyFileSync(site + "/tour.js", after + "/tour.js");

const browser = await webkit.launch();
const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 1400, height: 1150 } });
page.setDefaultTimeout(8000);
const errors = [];
page.on("pageerror", error => errors.push(error.message));
await page.route("**/*", route => {
  const url = new URL(route.request().url());
  const path = resolve(run, "." + url.pathname);
  if (url.hostname !== "localhost" || !path.startsWith(run + "/")) return route.abort();
  return route.fulfill({ path });
});

async function load(folder) {
  await page.goto("http://localhost/" + folder + "/index.html");
  await page.waitForSelector("#frame img");
  await page.evaluate(() => document.fonts.ready.then(() => true));
  // Coordinate changes are expected. Changes to content, pacing or destinations aren't.
  return page.evaluate(() => ({
    order, flows: order.map(f => tours[f].map(([id, ms, description, click]) => [id, ms, description, !!click, asset(id)])),
    cues: Object.entries(notes).map(([id, [label]]) => [id, label]),
    links: Object.entries(controls).map(([id, rows]) => [id, rows.map(([label, dest, ...boxes]) => [label, dest, boxes.length])]),
    working: Object.keys(activity), typing: Object.keys(reveals),
  }));
}

function encode(name) {
  const path = after + "/captures/" + name + ".webp";
  execFileSync("cwebp", ["-quiet", "-lossless", "-m", "2", raw + "/" + name + ".png", "-o", path]);
}

async function pack(name, boxes) {
  // One 2x scan of the changing regions per row, including the still at t=0.
  const result = await page.evaluate(async ({ name, boxes }) => {
    const canvas = document.createElement("canvas");
    canvas.width = boxes.reduce((n, [,,w]) => n + 2*w, 0);
    canvas.height = 36*40;
    const ctx = canvas.getContext("2d");
    for (let i = 0; i < 36; i++) {
      const source = new Image();
      source.src = "/raw/" + name + (i ? "-" + i : "") + ".png";
      await source.decode();
      if (source.width !== 2560 || source.height !== 1600) throw Error(name + " wrong capture dimensions");
      let left = 0;
      for (const [x,y,w] of boxes) {
        if (x < 0 || y < 0 || w <= 0 || x+w > 1280 || y+20 > 800) throw Error(name + " invalid motion crop");
        ctx.drawImage(source, x*2, y*2, w*2, 40, left, i*40, w*2, 40);
        left += w*2;
      }
    }
    const pixels = ctx.getImageData(0,0,canvas.width,canvas.height).data;
    const row = canvas.width * 40 * 4;
    if (!pixels.subarray(row).some((v,i) => v !== pixels[i % row])) throw Error(name + ": no movement in activity regions");
    let column = 0;
    const stale = boxes.filter(([,,w]) => {
      const start = column;
      column += w*8;
      for (let i = start; i < pixels.length-row; i += canvas.width*4) {
        for (let j = i; j < i+w*8; j++) if (pixels[j] !== pixels[j+row]) return false;
      }
      return true;
    });
    return { data: canvas.toDataURL().split(",")[1], stale };
  }, { name, boxes });
  writeFileSync(raw + "/" + name + "-motion.png", Buffer.from(result.data, "base64"));
  encode(name + "-motion");
  return result.stale;
}

async function compare(flowName, name) {
  const key = await page.evaluate(async ([f,name]) => {
    setFlow(f);
    jump(name);
    await prepare(asset(name));
    await new Promise(requestAnimationFrame);
    const img = screenFrame.lastElementChild;
    if (img.dataset.capture !== asset(name) || img.naturalWidth !== 2560 || img.naturalHeight !== 1600) throw Error("Bad capture " + name);
    return asset(name);
  }, [flowName,name]);
  const viewport = page.locator(".screen");
  const actual = await viewport.screenshot();
  // Render the independent raw WebKit PNG at precisely the same subpixel origin.
  await page.evaluate(async key => {
    const ref = new Image();
    ref.src = "/raw/" + key + ".png";
    ref.id = "reference";
    await ref.decode();
    ref.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
    screenFrame.style.visibility = "hidden";
    screen.append(ref);
  }, key);
  const expected = await viewport.screenshot();
  await page.evaluate(() => {
    screenFrame.style.visibility = "";
    document.getElementById("reference").remove();
  });
  assert(actual.equals(expected), name + " differs from the app capture");
  // Mark geometry only in a review screenshot, never in a candidate asset.
  await page.evaluate(() => {
    cues.click();
    for (const target of targets.children) target.style.outline = "2px solid cyan";
    for (const [rows, color] of [[activity[current] || [], "lime"], [reveals[current] || [], "magenta"]]) {
      for (const [x,y,w,h=20] of rows) {
        const rect = document.createElement("div");
        rect.style.cssText = "position:absolute;pointer-events:none;outline:1px solid " + color;
        Object.assign(rect.style, { left: x/12.8+"%", top: y/8+"%", width: w/12.8+"%", height: h/8+"%" });
        targets.append(rect);
      }
    }
  });
  await viewport.screenshot({ path: review + "/" + name + ".png" });
  await page.evaluate(() => cues.click());
}

async function layout(width, groups) {
  await page.setViewportSize({ width, height: 1150 });
  await page.evaluate(groups => {
    if (document.documentElement.scrollWidth > innerWidth || rail.scrollWidth > rail.clientWidth+1) throw Error("Horizontal overflow");
    for (const [f, names] of groups) {
      setFlow(f);
      for (const name of names) {
        current = name;
        positionNote();
        installTargets(name);
        const a = caption.getBoundingClientRect(), b = screen.getBoundingClientRect();
        const inside = r => r.left >= b.left-1 && r.right <= b.right+1 && r.top >= b.top-1 && r.bottom <= b.bottom+1;
        if (!inside(a)) throw Error(name + " clipped cue at " + innerWidth);
        for (const el of [outline, ...targets.children]) {
          const r = el.getBoundingClientRect();
          if (!inside(r) || !r.width || !r.height || (a.left < r.right && a.right > r.left && a.top < r.bottom && a.bottom > r.top))
            throw Error(name + " clipped or covered target at " + innerWidth);
        }
      }
    }
  }, groups);
}

// A cold Pages request can outlast the whole step. Force a late decode,
// then check that the clock and overlays still belong to the shown image.
async function delayedCapture() {
  await page.evaluate(() => {
    const decode = Image.prototype.decode;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    Image.prototype.decode = async function () {
      if (this.dataset.capture === "plugin-prompt") await gate;
      return decode.call(this);
    };
    window.releaseCapture = () => {
      Image.prototype.decode = decode;
      release();
    };
  });
  try {
    await page.locator('button[data-flow="plugin"]').click();
    await page.locator("#toggle").click();
    await page.waitForSelector(".screen.loading");
    assert(await page.evaluate(() =>
      !!frame && elapsed === 0 && current === "plugin-prompt" &&
      screenFrame.lastElementChild.dataset.capture === "lead" &&
      getComputedStyle(guide).visibility === "hidden" &&
      getComputedStyle(callout).visibility === "hidden" &&
      getComputedStyle(targets.firstElementChild).pointerEvents === "none"
    ), "the player advanced over a stale frame");
    await page.evaluate(() => window.releaseCapture());
    await page.waitForFunction(() => !loading && elapsed > 100 && !masks.hidden);
    assert(await page.evaluate(() => screenFrame.lastElementChild.dataset.capture === "plugin-prompt"));
  } finally {
    await page.evaluate(() => window.releaseCapture());
  }
}

async function playback() {
  await page.locator("#tour").evaluate(el => el.scrollIntoView({ behavior:"instant", block:"center" }));
  // No autoplay with Reduce Motion. Manual navigation shows settled text.
  // An explicit Play must still produce an animated walkthrough.
  await page.locator('button[data-flow="plugin"]').click();
  assert(await page.evaluate(() => !frame && current === "plugin-prompt" && masks.hidden));
  await page.locator("#toggle").click();
  await page.waitForFunction(() => current === "plugin-prompt" && elapsed > 550 && !masks.hidden);
  const pointer = await page.evaluate(() => getComputedStyle(guide).transform);
  await page.waitForFunction(pointer => {
    const style = getComputedStyle(guide);
    return style.display !== "none" && +style.opacity > 0 && style.transform !== pointer;
  }, pointer);
  await page.locator("#toggle").click();
  await page.locator('button[data-flow="plugin"]').click();
  await page.locator("#toggle").click();
  const click = async (label, dest) => {
    await page.locator('#targets [aria-label="' + label + '"]').first().click();
    await page.waitForFunction(dest => current === dest && screenFrame.lastElementChild?.dataset.capture === asset(dest), dest);
  };
  await click("Build CSV diff", "plugin-build");
  await page.locator("#toggle").click();
  await page.locator(".next").click();
  await click("Open tab", "plugin-menu");
  await click("Compare CSVs", "plugin-open");
  await click("Try sample exports", "plugin-inputs");
  await click("Compare", "plugin-rows");
  await click("Transaction ID", "plugin-match");
  await click("Row number", "plugin-rows");
  await click("Edit inputs", "plugin-inputs");
  await click("Compare", "plugin-rows");
  await click("Transaction ID", "plugin-match");
  await click("TX-013 date changed", "plugin-detail");
  await click("Format the CSV", "pr-entry");
  assert.equal(await page.evaluate(() => flow), "checks");
  await page.locator('button[data-flow="lead"]').click();
  await page.locator('#targets [aria-label="New thread"]').click();
  assert.equal(await page.evaluate(() => current), "picker");
  await page.locator(".previous").click();
  assert.equal(await page.evaluate(() => current), "projects");
  await page.locator(".next").click();
  assert.equal(await page.evaluate(() => current), "picker");
  await page.locator("#speed").click();
  assert.equal(await page.evaluate(() => rate), 1.5);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.locator('button[data-flow="checks"]').click();
  const seekBox = await page.locator("#seek").boundingBox();
  const y = seekBox.y + seekBox.height/2;
  await page.mouse.move(seekBox.x + 8, y);
  await page.mouse.down();
  await page.mouse.move(seekBox.x + seekBox.width*.34, y, { steps: 6 });
  await page.mouse.up();
  assert(await page.evaluate(() => !!frame && !!activity[current]), "seek did not resume on working step");
  await page.locator("#toggle").click();
  assert.equal(await page.evaluate(() => frame), 0);
  // Advance the real player clock to each boundary without spending three minutes.
  await page.evaluate(async () => {
    setFlow("lead");
    show("projects");
    play();
    for (const f of order) {
      for (const [name, ms] of tours[f]) {
        await prepare(asset(name));
        await new Promise(requestAnimationFrame);
        if (flow !== f || current !== name || screenFrame.lastElementChild.dataset.capture !== asset(name)) throw Error("Wrong step " + name);
        if (activity[name]) await strips[name].decode();
        elapsed = 1050;
        await new Promise(requestAnimationFrame);
        if (reveals[name] && masks.hidden) throw Error("Missing typing or response reveal " + name);
        if (activity[name] && counters.hidden) throw Error("Missing motion " + name);
        elapsed = ms;
        await new Promise(requestAnimationFrame);
      }
    }
    pause();
    if (current !== "projects") throw Error("Tour did not loop");
  });
}

try {
  // During a deliberate story edit, read the new timeline before encoding
  // its assets. The poster also preloads the initial workspace.
  if (editingStory) { encode("lead"); encode("projects"); }
  const baseline = await load(editingStory ? "candidate" : "website");
  assert.deepEqual(baseline.order, flows);
  const groups = baseline.order.map((f, i) => [f, [...baseline.flows[i].map(([id]) => id), ...(f === "lead" ? ["live-web","thread-web"] : [])]]);
  const captures = new Set(baseline.flows.flat().map(row => row[4]).concat("live-web", "thread-web"));
  const names = [...captures, ...baseline.working.map(k => k + "-motion")].map(k => k + ".webp").sort();
  if (!editingStory) assert.deepEqual(names, readdirSync(before + "/captures").filter(k => k.endsWith(".webp")).sort());
  const issues = [];
  console.log("Encoding", captures.size, "WebKit captures");
  for (const key of captures) encode(key);
  const candidate = await load("candidate");
  if (!editingStory) assert.deepEqual(candidate, baseline, "The refresh changed the story");
  console.log("Packing working indicators");
  for (const [name, boxes] of Object.entries(await page.evaluate(() => activity))) {
    const stale = await pack(name, boxes);
    for (const box of stale) issues.push({ name, problem: "static activity crop", box });
  }
  const links = await page.evaluate(() => controls);
  for (const key of captures) {
    const measured = readFileSync(raw + "/" + key + ".jsonl", "utf8").trim().split("\n").map(line => JSON.parse(line));
    for (const [label, , ...rects] of links[key] || []) {
      for (const box of rects) {
        // The worker card and Thread Info can list the same two threads in
        // opposite orders. Check each against the corresponding named row.
        const worker = { "API thread":"Build the export endpoint", "Web thread":"Add the download button" }[label];
        const match = measured.filter(([name]) => {
          if (worker && ["work","lead"].includes(key)) return name.startsWith((box[0] > 900 ? "" : "Open child thread, ") + worker);
          if (label === "Compare CSVs") return name === "Compare CSVs CSV diff";
          if (label === "Format the CSV") return name.includes("Format the CSV");
          if (label === "Open PR #145" && box[0] > 900) return name.startsWith("Use posted dates in CSV exports #145");
          if (label.startsWith("Citation ")) return name === label.replace("Citation ", "Result ");
          return name === label;
        });
        if (match.length !== 1) continue; // Other labels and duplicates need visual review.
        const [, x,y,w,h] = match[0];
        const [cx,cy,bw,bh] = box;
        if (cx+bw/2 < x || cx+bw/2 > x+w || cy+bh/2 < y || cy+bh/2 > y+h)
          issues.push({ name:key, problem:"target center missed " + label, box, measured:[x,y,w,h] });
      }
    }
  }
  writeFileSync(review + "/alignment.json", JSON.stringify(issues, null, 2));
  if (issues.length) console.warn("Review moved or static regions before use:", issues);
  // Check every native pixel as well as the scaled player. This catches a single
  // changed glyph pixel even if interpolation hides it in the viewport screenshot.
  for (const file of names) {
    await page.evaluate(async file => {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d", { willReadFrequently:true });
      async function pixels(src) {
        const img = new Image();
        img.src = src;
        await img.decode();
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        ctx.drawImage(img,0,0);
        return new Uint32Array(ctx.getImageData(0,0,canvas.width,canvas.height).data.buffer);
      }
      const a = await pixels("/raw/" + file.replace(".webp", ".png"));
      const b = await pixels("captures/" + file);
      if (a.length !== b.length) throw Error("Wrong size " + file);
      for (let i=0; i<a.length; i++) if (a[i] !== b[i]) throw Error("Non-lossless image " + file);
    }, file);
  }
  // Reload after packing so no previous strip can satisfy a decode.
  await load("candidate");
  await page.locator("#cues").click();
  for (const [f, keys] of groups) for (const name of keys) await compare(f, name);
  console.log(captures.size, "unique app frames matched,", baseline.working.length, "motion strips packed");
  await page.locator("#cues").click();
  for (const width of [320,360,390,728,781,840,1280]) await layout(width, groups);
  for (const [width, colorScheme] of [[1280,"dark"],[390,"light"]]) {
    await page.setViewportSize({ width, height: 1100 });
    await page.emulateMedia({ colorScheme });
    for (const folder of ["website","candidate"]) {
      await load(folder);
      await page.locator("#tour").screenshot({ path: review + "/" + folder + "-" + width + ".png" });
    }
    await playback();
    await page.emulateMedia({ reducedMotion: "reduce" });
  }
  await load("candidate");
  await delayedCapture();
  assert.deepEqual(errors, []);
  console.log("Playback verified. Review", review, "before copying any candidate assets.");
  if (issues.length) console.warn(issues.length, "alignment warnings. Resolve these before publishing.");
} finally {
  await browser.close();
}

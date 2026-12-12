const $ = (selector, root = document) => root.querySelector(selector);

const art = $(".art");
// Crop the two sides separately on phones so the ladle keeps its shape.
const background = $("img",art);
background.after(background.cloneNode());

// Tiny sparks drift above the molten edges, leaving the text area clear.
for (let i = 1; i <= 44; i++) {
  const spark = document.createElement("span");
  const side = i % 2 ? "left" : "right";
  spark.style.cssText = `${side}:${i * 19 % 24}%;top:${30 + i * 31 % 64}%;
    --drift:${i % 2 ? 1 : -1}em;animation-delay:-${i * .74}s;animation-duration:${4 + i % 5}s`;
  art.append(spark);
}

// Each frame is a WebKit capture of the app with fictional mock-daemon data.
const capture = name => "captures/" + name + ".webp";
const icons = {
  threads:"M8 3a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zm0 13a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zm0-8v8m0-6c0 4 10 4 10 0V8m0-5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  checks:"M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM8 12l3 3 5-6",
  board:"M3 3h7v10H3zM14 3h7v6h-7zM3 17h7v4H3zM14 13h7v8h-7z",
  search:"M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0zm-2 5.5L21.5 21",
  previous:"m15 5-7 7 7 7", next:"m9 5 7 7-7 7",
  check:"m4 12 5 5L20 6",
  copy:"M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2zM4 15H3V5a2 2 0 0 1 2-2h10v1",
  right:"M4 12h16m-7-7 7 7-7 7",
  down:"M12 4v16m-7-7 7 7 7-7", up:"M12 20V4m-7 7 7-7 7 7",
  play:"M6 4.5v15l13-7.5z", pause:"M8 5h2v14H8zm6 0h2v14h-2z",
};
const icon = name => `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[name]}"/></svg>`;
document.querySelectorAll("[data-icon]").forEach(node => node.outerHTML = icon(node.dataset.icon));

// Each step holds the app view, duration, caption and optional next click.
// A step without a click keeps the cursor where the last action left it.
const tours = {
  lead: [
    ["projects", 4600, "The Activity workspace brings the API and web projects together.", [68,72]],
    ["picker", 4100, "Start a thread that can work in both repos.", [464,242]],
    ["workspace", 6800, "Ask it to split the feature between two agents and test their work together.", [1203,533]],
    ["work", 5100, "One agent builds the export API. The other adds the download button.", [432,353]],
    ["live-api", 4900, "Open the API thread beside the lead to watch the tests run."],
    ["lead", 4800, "Both agents opened pull requests. The lead links them here automatically.", [217,244]],
    ["review-api", 4300, "Open both PRs together. The API change needs review.", [916,75]],
    ["review-web", 4400, "The web change is approved. Both tabs stay beside the lead."],
  ],
  search: [
    ["search-open", 4100, "Open Agent search to ask a question across threads.", [320,134]],
    ["query", 5400, "Why did the CSV contain 38 rows when the page showed 25?"],
    ["finding", 3800, "Agent search checks the conversations behind the export."],
    ["answer", 5400, "The export includes both pages. Follow a citation to verify the answer.", [1058,211]],
    ["cite1", 4400, "The web agent found a limit of 25 rows per page.", [328,406]],
    ["cite2", 4400, "The API returns every transaction in the selected date range.", [325,492]],
    ["cite3", 4200, "The lead tested the export with all 38 transactions.", [272,201]],
    ["summary", 5000, "25 rows on page one, 13 on page two. All 38 are accounted for."],
  ],
  checks: [
    ["pr-entry", 4400, "Thread Info flags a failed check on PR #145.", [1020,317]],
    ["pr", 3900, "Expand the checks to see which one failed.", [1046,446]],
    ["checks", 5400, "Only the CSV snapshot failed. Send it back to the agent that opened the PR.", [902,567]],
    ["reproduce", 5000, "The agent reproduces the failure and finds a one-day difference."],
    ["repair", 5500, "The snapshot still expects the purchase date. The agent updates it and reruns the tests."],
    ["push", 4600, "All ten local tests pass. The agent pushes the fix to #145."],
    ["checking", 4000, "The checks run again on the same pull request."],
    ["request", 5200, "While you wait, the API thread needs permission to run a test.", [90,218]],
    ["permission", 4800, "Open Recent messages to see why the agent wants to run this command.", [408,514]],
    ["context", 5700, "It’s testing the last day of the month. Allow this run once.", [875,464]],
    ["approved", 4100, "The API thread can continue. Your pull request stayed open."],
    ["fixed", 4500, "All six checks passed. PR #145 is ready for review."],
  ],
  board: [
    ["board-prompt", 6000, "Ask for a live dashboard of the two export PRs, with checks and approvals.", [858,745]],
    ["board-read", 4800, "The agent looks up both PRs and reads their latest check results."],
    ["board-write", 5600, "It builds the page, adds a review filter, and checks that the page works."],
    ["board", 5800, "The dashboard opens beside the thread. Filter to PRs that still need review.", [927,428]],
    ["board-filter", 4400, "Only the API change needs a reviewer. Open its check summary.", [866,537]],
    ["board-detail", 4100, "Five checks have passed. The last one is still running."],
    ["board-done", 4800, "The final check passes and the dashboard updates on its own.", [838,428]],
    ["board-all", 5000, "All 12 checks passed across both projects. The API still needs approval."],
  ],
};

// Boxes are in 1280 × 800 app coordinates. One action can have several targets,
// such as the same worker in the conversation and the Thread Info sidebar.
const controls = {
  projects: [["New thread", "picker", [12,52,228,40]]],
  picker: [["Choose Activity", "workspace", [357,215,566,54]]],
  workspace: [["Start both threads", "work", [1187,517,32,32]], ["See the workspace", "projects", [416,418,100,28]]],
  work: [
    ["API thread", "live-api", [294,341,600,25], [942,363,277,26]],
    ["Web thread", "live-web", [294,316,600,25], [942,337,277,26]],
  ],
  "live-api": [["Back to the lead", "work", [12,192,228,61]], ["Web thread", "live-web", [294,338,406,25]]],
  "live-web": [["Back to the lead", "work", [12,192,228,61]], ["API thread", "live-api", [294,363,406,25]]],
  lead: [
    ["API #86", "review-api", [942,353,306,58], [313,418,100,22], [198,230,40,28]],
    ["Web #142", "review-web", [942,295,306,58], [313,442,112,22]],
    ["API thread", "thread-api", [942,502,306,26], [294,341,600,25]],
    ["Web thread", "thread-web", [942,476,306,26], [294,316,600,25]],
  ],
  "thread-api": [["Open API #86", "review-api", [313,429,100,22], [973,358,101,22]], ["Back to Thread Info", "lead", [12,192,228,61]], ["Web thread", "thread-web", [294,325,406,25]]],
  "thread-web": [["Open Web #142", "review-web", [313,470,110,22]], ["Back to Thread Info", "lead", [12,192,228,61]], ["API thread", "thread-api", [294,350,406,25]]],
  "review-api": [["Web #142", "review-web", [876,61,85,28], [313,470,110,22]], ["Back to Thread Info", "lead", [12,192,228,61]]],
  "review-web": [["API #86", "review-api", [795,61,79,28], [313,429,100,22]], ["Back to Thread Info", "lead", [12,192,228,61]]],
  "pr-entry": [["Open PR #145","pr",[942,295,306,58],[188,231,48,25]]],
  pr: [["All 6 checks","checks",[994,435,105,24]],["Fix in this thread","reproduce",[842,435,127,24]]],
  checks: [["Fix in this thread","reproduce",[842,555,127,24]],["Show less","pr",[994,555,105,24]]],
  request: [["Open the API thread’s request","permission",[12,190,228,52]]],
  permission: [["Recent messages","context",[351,500,128,28]],["Allow once","approved",[822,448,105,31]]],
  context: [["Hide recent messages","permission",[351,500,128,28]],["Allow once","approved",[822,448,105,31]]],
  "search-open": [["Ask about the CSV","query",[180,116,780,42]]],
  query: [["Search for the answer","finding",[180,116,780,42]]],
  "board-prompt": [["Build the dashboard","board-read",[842,729,32,32]]],
  board: [["Needs review","board-filter",[877,414,106,28]]],
  "board-filter": [["All PRs","board",[806,414,65,28]],["Expand check summary","board-detail",[821,528,414,18]]],
  "board-detail": [["All PRs","board",[806,414,65,28]],["Collapse check summary","board-filter",[821,528,414,18]]],
  "board-done": [["All PRs","board-all",[806,414,65,28]]],
  "board-all": [["Needs review","board-done",[877,414,106,28]]],
};

// Native Agent search rows and inline source links share the same destinations.
const results = [
  ["Answer","answer",[149,165,423,80]],
  ["Web thread","cite1",[149,280,423,80]],
  ["API thread","cite2",[149,362,423,98]],
  ["Lead thread","cite3",[149,462,423,80]],
];
controls.answer = controls.summary = [
  ...results, ["Citation 1","cite1",[1043,194,32,34]],
  ["Citation 2","cite2",[779,214,32,34]], ["Citation 3","cite3",[676,261,32,34]],
];
controls.cite1 = controls.cite2 = controls.cite3 = results;

const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const screenFrame = $("#frame"), targets = $("#targets"), guide = $("#guide");
const steps = $("#steps"), toggle = $("#toggle"), caption = $("#caption"), time = $("#time");
const rail = $(".flows");
const flows = Array.from(rail.querySelectorAll("[data-flow]"));
const order = flows.map(button => button.dataset.flow);
const adjacent = delta => order[(order.indexOf(flow) + delta + order.length) % order.length];
let flow = "lead", timeline = tours.lead, index = 0;
let frame = 0, elapsed = 0, lastTick = 0, poster = true;
const clamp = t => Math.min(1, Math.max(0, t));
const smooth = t => clamp(t)**2 * (3 - 2*clamp(t));

const asset = name => name === "summary" ? "answer" : name;

// Decode the incoming capture and the next one ahead of use. Leave the
// outgoing image mounted and fully opaque until its replacement covers it.
const buffer = new Map();
function prepare(key) {
  if (activity[key] && !strips[key]) {
    strips[key] = new Image();
    strips[key].src = capture(key+"-motion");
  }
  if (!buffer.has(key)) {
    const img = new Image();
    img.src = capture(key);
    img.dataset.capture = key;
    const decoded = img.decode().then(() => img).catch(() => null);
    buffer.set(key, decoded);
    if (buffer.size > 3) buffer.delete(buffer.keys().next().value);
  }
  return buffer.get(key);
}
let request = 0;
async function present(key, description) {
  const ticket = ++request;
  const img = await prepare(key);
  if (ticket !== request) return;
  if (!img) {
    buffer.delete(key);
    pause();
    caption.textContent = "Couldn’t load this step. Choose it again to retry.";
    return;
  }
  buffer.delete(key);
  if (screenFrame.lastElementChild?.dataset.capture === key) {
    screenFrame.lastElementChild.alt = description;
    return;
  }
  const outgoing = Array.from(screenFrame.children);
  for (const old of outgoing) old.setAttribute("aria-hidden", "true");
  img.alt = description;
  screenFrame.append(img);
  if (outgoing.length && !reduced.matches) {
    const fade = img.animate([{opacity:0},{opacity:1}], {duration:310, easing:"cubic-bezier(.37,0,.22,1)"});
    await fade.finished.catch(() => {});
  }
  for (const old of outgoing) old.remove();
}

// Six seconds of the app's actual timers and working indicators at 6 fps.
// Each 20px row stores the changing regions side by side, at 2× resolution.
const activity = {
  reproduce: [[296,496,184],[450,633,120],[190,649,44],[190,579,44]],
  repair: [[296,460,184],[450,633,120],[190,649,44],[190,579,44],[618,599,100]],
  push: [[296,382,184],[450,633,120],[190,649,44],[190,579,44]],
  "board-read": [[296,496,184],[532,633,120],[190,649,44]],
  "board-write": [[296,480,184],[532,633,120],[190,649,44],[780,599,100]],
};
const counters = document.createElement("canvas");
counters.width = 2560;
counters.height = 1600;
counters.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
counters.hidden = true;
counters.setAttribute("aria-hidden","true");
screenFrame.after(counters);
const context = counters.getContext("2d");
const strips = {};
let lastStrip, lastRow;
function updateActivity(key) {
  const strip = strips[key];
  counters.hidden = reduced.matches || !strip?.naturalWidth || elapsed < 310;
  if (counters.hidden) return;
  const row = Math.min(35, Math.floor(elapsed * 6/1000));
  if (lastStrip === strip && lastRow === row) return;
  if (lastStrip !== strip) context.clearRect(0,0,counters.width,counters.height);
  lastStrip = strip;
  lastRow = row;
  let left = 0;
  for (const [x,y,w] of activity[key]) {
    context.drawImage(strip,left,row*40,w*2,40,x*2,y*2,w*2,40);
    left += w*2;
  }
}

// Reveal the search text in the capture so the app's font metrics stay fixed.
const fields = {
  query:[182,129,452,17,"#14181e",1570,59],
};
const cover = document.createElement("span");
cover.style.cssText = "position:absolute;pointer-events:none;transform-origin:right";
screenFrame.after(cover);
let animateField = true;
function typeInField(key) {
  const field = fields[key];
  if (!field || !animateField || reduced.matches) {
    cover.hidden = true;
    return;
  }
  const [x,y,w,h,color,duration,count] = field;
  const visible = Math.floor(clamp((elapsed-300)/duration)*count)/count;
  if (visible === 1) {
    cover.hidden = true;
    return;
  }
  cover.hidden = false;
  Object.assign(cover.style, {
    left:x/12.8+"%", top:y/8+"%", width:w/12.8+"%", height:h/8+"%",
    background:color, transform:"scaleX("+(1-visible)+")",
  });
}

// Travel from the previous destination, including through frames where
// the app updates on its own. The press straddles the change of screen.
function clickAt(i) {
  if (i < 0) return null;
  return timeline[i][3];
}
function pointerAt(i) {
  for (; i >= 0; i--) {
    if (timeline[i][0] === "query") return [680,172];
    if (clickAt(i)) return clickAt(i);
  }
  return [545,389];
}

function movePointer() {
  updateActivity(timeline[index][0]);
  const [x0,y0] = pointerAt(index-1), [x1,y1] = pointerAt(index);
  const remaining = timeline[index][1] - elapsed;
  const distance = Math.hypot(x1-x0,y1-y0);
  const travel = Math.min(1230, 570 + distance*.62);
  const progress = smooth((timeline[index][0] === "query" ? elapsed-300 : travel+300-remaining)/travel);
  const arc = Math.sin(progress*Math.PI)*Math.min(42,distance*.1);
  const x = x0+(x1-x0)*progress, y = y0+(y1-y0)*progress-arc;
  const release = clickAt(index-1) ? elapsed : Infinity;
  const press = clickAt(index) ? remaining : Infinity;
  const scale = 1 - .19*(1-smooth(Math.min(release,press)/140));
  const start = index === 0 ? smooth(elapsed/340) : 1;
  const end = index === timeline.length-1 ? smooth(remaining/600) : 1;
  guide.style.opacity = start*end;
  guide.style.transform = `translate3d(${x*screenFrame.clientWidth/1280}px,${y*screenFrame.clientHeight/800}px,0) translate(-8%,-7%) scale(${scale})`;
  guide.style.setProperty("--pulse", (1-clamp(release/440))*.92);
  guide.style.setProperty("--ring", .4+smooth(release/440)*1.85);
}

function activate(name) {
  jump(name);
  if (["reproduce", "finding", "board-read", "approved"].includes(name)) play();
}

function installTargets(name) {
  const focus = targets.contains(document.activeElement);
  targets.replaceChildren();
  for (const [label,destination,...boxes] of controls[name] || []) {
    boxes.forEach(([x,y,w,h],i) => {
      const button = document.createElement("button");
      button.setAttribute("aria-label",label);
      if (i) button.tabIndex = -1;
      button.style.cssText = `left:${x/12.8}%;top:${y/8}%;width:${w/12.8}%;height:${h/8}%`;
      button.onclick = () => activate(destination);
      targets.append(button);
    });
  }
  if (focus) {
    const next = targets.firstElementChild || toggle;
    next.focus({preventScroll:true});
  }
}

targets.onkeydown = event => {
  if (flow !== "search" || index < 3) return;
  const selected = Math.max(0,results.findIndex(([,name]) => name === timeline[index][0]));
  const i = {ArrowDown:selected+1, ArrowUp:selected-1, Home:0, End:3, Escape:0}[event.key];
  if (i === undefined) return;
  event.preventDefault();
  const next = Math.min(Math.max(0,i),3);
  jump(results[next][1]);
  targets.children[next].focus({preventScroll:true});
};

function clock(ms) {
  const seconds = Math.floor(ms/1000);
  return Math.floor(seconds/60) + ":" + String(seconds%60).padStart(2,"0");
}
function updateMeter() {
  const duration = timeline[index][1];
  const fraction = poster ? 0 : clamp(elapsed/duration);
  steps.children[index].style.setProperty("--progress",fraction);
  const total = timeline.reduce((sum,row) => sum+row[1],0);
  const position = poster ? 0 : timeline.slice(0,index).reduce((sum,row) => sum+row[1],elapsed);
  const label = clock(position) + " / " + clock(total);
  if (time.textContent !== label) time.textContent = label;
}

function show(name, initial = false) {
  poster = initial;
  elapsed = 0;
  const stage = name.startsWith("thread-") ? "lead" : name === "live-web" ? "live-api" : name;
  index = timeline.findIndex(row => row[0] === stage);
  let description = timeline[index][2];
  if (name.startsWith("thread-")) description = "Read the child thread’s changes and test results beside the lead.";
  if (name === "live-web") description = "Follow the web thread’s progress beside the lead.";
  caption.textContent = description;
  counters.hidden = true;
  animateField = true;
  cover.hidden = true;
  present(asset(name),description);
  const next = timeline[poster ? 0 : index+1] || tours[adjacent(1)][0];
  prepare(asset(next[0]));
  installTargets(name);
  Array.from(steps.children).forEach((button,i) => {
    button.setAttribute("aria-current", !poster && i === index ? "step" : "false");
    button.style.setProperty("--progress", !poster && i < index ? 1 : 0);
  });
  updateMeter();
}

function setToggle() {
  toggle.setAttribute("aria-label",frame ? "Pause tour" : "Play tour");
  toggle.innerHTML = icon(frame ? "pause" : "play");
}
function pause(keepPointer = false) {
  cancelAnimationFrame(frame);
  frame = 0;
  if (!keepPointer) guide.style.opacity = 0;
  setToggle();
}
function play() {
  if (frame) return;
  if (poster) show(timeline[0][0]);
  lastTick = performance.now();
  frame = requestAnimationFrame(tick);
  setToggle();
}
function tick(now) {
  elapsed += Math.min(80, Math.max(0,now-lastTick));
  lastTick = now;
  if (elapsed >= timeline[index][1]) {
    const over = elapsed - timeline[index][1];
    if (index === timeline.length-1) {
      setFlow(adjacent(1));
      show(timeline[0][0]);
    } else {
      show(timeline[index+1][0]);
    }
    elapsed = over;
  }
  typeInField(timeline[index][0]);
  movePointer();
  updateMeter();
  frame = requestAnimationFrame(tick);
}

function jump(name) {
  pause();
  show(name);
  // Seeking exposes the full field. Keep that text visible when Play resumes.
  animateField = false;
}

function reveal(button, animate = true) {
  rail.scrollTo({
    left:button.offsetLeft + (button.offsetWidth - rail.clientWidth)/2,
    behavior:animate && !reduced.matches ? "smooth" : "instant",
  });
}
function setFlow(key) {
  flow = key;
  timeline = tours[key];
  flows.forEach(button => button.setAttribute("aria-pressed",button.dataset.flow === key));
  reveal(flows[order.indexOf(key)]);
  const focused = steps.contains(document.activeElement);
  steps.replaceChildren();
  for (const [name,ms,description] of timeline) {
    const step = document.createElement("button");
    step.title = description;
    step.setAttribute("aria-label",description);
    step.style.flexGrow = ms;
    step.onclick = () => jump(name);
    steps.append(step);
  }
  if (focused) steps.firstElementChild.focus({preventScroll:true});
}
function selectFlow(key) {
  pause();
  setFlow(key);
  show(timeline[0][0]);
  if (!reduced.matches) play();
}
flows.forEach(button => {
  button.onclick = () => selectFlow(button.dataset.flow);
  button.onfocus = () => {
    if (button.matches(":focus-visible")) reveal(button);
  };
});
$(".previous").onclick = () => selectFlow(adjacent(-1));
$(".next").onclick = () => selectFlow(adjacent(1));
rail.onkeydown = event => {
  const i = flows.indexOf(event.target);
  const dest = {ArrowLeft:i-1, ArrowRight:i+1, Home:0, End:flows.length-1}[event.key];
  if (dest === undefined) return;
  event.preventDefault();
  const button = flows[(dest+flows.length)%flows.length];
  button.focus({preventScroll:true});
  selectFlow(button.dataset.flow);
};
new ResizeObserver(() => reveal(flows[order.indexOf(flow)],false)).observe(rail);
$(".play-tour").onclick = () => {
  $("#tour").scrollIntoView({block:"start"});
  toggle.focus({preventScroll:true});
  play();
};
toggle.onclick = () => frame ? pause(true) : play();
document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
new IntersectionObserver(([entry]) => {
  if (!entry.isIntersecting && frame) pause();
}).observe($("#tour"));
setFlow("lead");
show("lead",true);

for (const button of document.querySelectorAll(".command button")) {
  const code = button.previousElementSibling;
  const status = $("span", button);
  const path = $("path", button);
  let restore;
  button.onclick = async () => {
    clearTimeout(restore);
    let copied = false;
    try {
      await navigator.clipboard.writeText(code.textContent);
      copied = true;
    } catch {
      const selection = window.getSelection();
      selection.selectAllChildren(code);
      // A downloaded page may lack the asynchronous Clipboard API.
      copied = document.execCommand?.("copy") || false;
      if (copied) selection.removeAllRanges();
    }
    status.textContent = copied ? "Copied" : "Press ⌘C";
    button.classList.toggle("copied",copied);
    path.setAttribute("d",copied ? icons.check : icons.copy);
    restore = setTimeout(() => {
      status.textContent = "Copy";
      button.classList.remove("copied");
      path.setAttribute("d",icons.copy);
    }, 2600);
  };
}

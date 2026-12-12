const $ = (selector, root = document) => root.querySelector(selector);

const art = $(".art");
// Each side of the same artwork has its own crop.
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
  cues:"M4 4h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-5l-3 4-3-4H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM7 9h10M7 13h6",
  backStep:"M6 5v14M18 5 8 12l10 7Z", nextStep:"M18 5v14M6 5l10 7-10 7Z",
  threads:"M8 3a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zm0 13a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zm0-8v8m0-6c0 4 10 4 10 0V8m0-5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  checks:"M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM8 12l3 3 5-6",
  board:"M3 3h7v10H3zM14 3h7v6h-7zM3 17h7v4H3zM14 13h7v8h-7z",
  plugin:"M9 4a3 3 0 0 1 6 0h4a1 1 0 0 1 1 1v4a3 3 0 0 1 0 6v4a1 1 0 0 1-1 1h-4a3 3 0 0 0-6 0H5a1 1 0 0 1-1-1v-4a3 3 0 0 0 0-6V5a1 1 0 0 1 1-1z",
  search:"M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0zm-2 5.5L21.5 21",
  check:"m4 12 5 5L20 6",
  copy:"M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2zM4 15H3V5a2 2 0 0 1 2-2h10v1",
  right:"M4 12h16m-7-7 7 7-7 7",
  down:"M12 4v16m-7-7 7 7 7-7", up:"M12 20V4m-7 7 7-7 7 7",
  play:"M6 4.5v15l13-7.5z", pause:"M8 5h2v14H8zm6 0h2v14h-2z",
};
const icon = name => `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[name]}"/></svg>`;
document.querySelectorAll("[data-icon]").forEach(node => node.outerHTML = icon(node.dataset.icon));

// Each step holds the app view, duration, accessible description and optional next click.
// A step without a click keeps the cursor where the last action left it.
const tours = {
  lead: [
    ["projects", 3200, "The Activity workspace brings the API and web projects together.", [68,72]],
    ["picker", 3200, "Start a thread that can work in both repos.", [464,242]],
    ["workspace", 5650, "Ask it to split the feature between two agents and test their work together.", [1203,533]],
    ["work", 5100, "One agent builds the export API. The other adds the download button.", [432,353]],
    ["live-api", 4900, "Open the API thread beside the lead to watch the tests run."],
    ["thread-api", 3200, "The API agent opens PR #86 after all 12 tests pass.", [81,219]],
    ["lead", 4800, "Both agents opened pull requests. The lead links them here automatically.", [217,244]],
    ["review-api", 4300, "Open both PRs together. The API change needs review.", [916,75]],
    ["review-web", 4400, "The web change is approved. Both tabs stay beside the lead.", [81,219]],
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
    ["board-prompt", 5250, "Ask for a live dashboard of the two export PRs, with checks and approvals.", [858,745]],
    ["board-read", 4800, "The agent looks up both PRs and reads their latest check results."],
    ["board-write", 5600, "It builds the page, adds a review filter, and checks that the page works."],
    ["board", 5800, "The dashboard opens beside the thread. Filter to PRs that still need review.", [927,428]],
    ["board-filter", 4400, "Only the API change needs a reviewer. Open its check summary.", [866,537]],
    ["board-detail", 4100, "Five checks have passed. The last one is still running."],
    ["board-done", 4800, "The final check passes and the dashboard updates on its own.", [838,428]],
    ["board-all", 5000, "All 12 checks passed across both projects. The API still needs approval.", [367,696]],
  ],
  plugin: [
    ["plugin-prompt", 4750, "Ask the agent to build a reusable CSV diff plugin that can match transactions by ID.", [698,746]],
    ["plugin-build", 3900, "The agent builds the plugin and tests it with 38 transactions in reverse order."],
    ["plugin-ready", 3250, "The new plugin is available in every pane. Open the plus menu.", [934,75]],
    ["plugin-menu", 2750, "Choose Compare CSVs under Plugins.", [1008,281]],
    ["plugin-open", 3100, "CSV diff opens in its own tab. Try the two sample exports.", [886,478]],
    ["plugin-inputs", 2800, "The same transactions are in a different order. Compare the two exports.", [1205,478]],
    ["plugin-rows", 4000, "All 38 rows look different by position. Match by transaction ID instead.", [1186,288]],
    ["plugin-match", 3300, "Only one transaction changed. Expand TX-013 to see the difference.", [1040,554]],
    ["plugin-detail", 4050, "The date moved from May 6 to May 7. Open the CSV formatting thread.", [104,367]],
  ],
};

// Boxes are in 1280 × 800 app coordinates. One action can have several targets,
// such as the same worker in the conversation and the Thread Info sidebar.
const controls = {
  projects: [["New thread", "picker", [12,52,228,40]]],
  picker: [["Choose Activity", "workspace", [357,215,566,54]]],
  workspace: [["Start both threads", "work", [1187,517,32,32]], ["See the workspace", "projects", [416,418,100,28]]],
  work: [
    ["API thread", "live-api", [294,341,600,25], [942,332,277,28]],
    ["Web thread", "live-web", [294,316,600,25], [942,360,277,28]],
  ],
  "live-api": [["Back to the lead", "work", [12,192,228,61]], ["Web thread", "live-web", [294,338,406,25]]],
  "live-web": [["Back to the lead", "work", [12,192,228,61]], ["API thread", "live-api", [294,363,406,25]]],
  lead: [
    ["API #86", "review-api", [942,353,306,58], [313,418,100,22], [198,230,40,28]],
    ["Web #142", "review-web", [942,295,306,58], [313,442,112,22]],
    ["API thread", "thread-api", [942,476,306,26], [294,341,600,25]],
    ["Web thread", "thread-web", [942,502,306,26], [294,316,600,25]],
  ],
  "thread-api": [["Open API #86", "review-api", [313,429,100,22], [973,358,101,22]], ["Back to Thread Info", "lead", [12,192,228,61]], ["Web thread", "thread-web", [294,325,406,25]]],
  "thread-web": [["Open Web #142", "review-web", [313,470,110,22]], ["Back to Thread Info", "lead", [12,192,228,61]], ["API thread", "thread-api", [294,350,406,25]]],
  "review-api": [["Web #142", "review-web", [876,61,85,28], [313,470,110,22]], ["Back to Thread Info", "lead", [12,192,228,61]]],
  "review-web": [["API #86", "review-api", [795,61,79,28], [313,429,100,22]], ["Back to Thread Info", "lead", [12,192,228,61]]],
  "pr-entry": [["Open PR #145","pr",[942,295,306,42],[188,231,48,25]]],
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
  "board-all": [["Needs review","board-done",[877,414,106,28]], ["Build a plugin","plugin-prompt",[294,666,428,64]]],
  "plugin-prompt": [["Build CSV diff","plugin-build",[682,730,32,32]]],
  "plugin-ready": [["Open tab","plugin-menu",[920,61,28,28]]],
  "plugin-menu": [["Compare CSVs","plugin-open",[925,265,213,32]], ["Close menu","plugin-ready",[920,61,28,28]]],
  "plugin-open": [["Try sample exports","plugin-inputs",[809,460,150,35]]],
  "plugin-inputs": [["Compare","plugin-rows",[1163,460,84,35]]],
  "plugin-rows": [["Transaction ID","plugin-match",[1134,271,113,34]], ["Edit inputs","plugin-inputs",[1153,195,94,35]]],
  "plugin-match": [["TX-013 date changed","plugin-detail",[809,531,438,48]]],
  "plugin-detail": [["Collapse TX-013","plugin-match",[809,531,438,48]], ["Format the CSV","pr-entry",[12,334,228,62]]],
};

for (const key of ["plugin-match", "plugin-detail"]) {
  controls[key].push(["Row number","plugin-rows",[1029,271,101,34]], ["Edit inputs","plugin-inputs",[1153,195,94,35]]);
}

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
// Reduce Motion prevents autoplay. Play is an explicit opt-in for this
// visit. The next/previous buttons and chapter tabs still work as stills.
let motion = !reduced.matches;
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

// Decode the incoming capture and look two steps ahead. Leave the
// outgoing image mounted and fully opaque until its replacement covers it.
const buffer = new Map();
function prepare(key, priority="high") {
  if (activity[key] && !strips[key]) {
    strips[key] = new Image();
    strips[key].src = capture(key+"-motion");
  }
  if (!buffer.has(key)) {
    const img = new Image();
    img.fetchPriority = priority;
    img.src = capture(key);
    img.dataset.capture = key;
    const decoded = img.decode().then(() => img).catch(() => null);
    buffer.set(key, { img, decoded });
    if (buffer.size > 3) buffer.delete(buffer.keys().next().value);
  }
  const entry = buffer.get(key);
  if (priority === "high") entry.img.fetchPriority = priority;
  return entry.decoded;
}

// All boxes are in the app's original 1280 × 800 coordinate space. No app
// text, chrome, icons or badges are drawn by the tour.
const notes = {
  projects: ["Start a thread for both repos", 16,56,218,31,"right"],
  picker: ["Choose the Activity workspace", 358,215,564,54,"below"],
  workspace: ["Split the work between two agents", 293,453,934,104,"below"],
  work: ["Two agents work in parallel", 293,285,602,82,"above"],
  "live-api": ["Watch the API tests run", 807,305,420,39,"above"],
  "live-web": ["Follow the web agent", 795,242,444,137,"below"],
  "thread-api": ["12 tests passed. PR #86 is open.", 806,352,377,32,"below"],
  "thread-web": ["8 tests passed. PR #142 is open.", 806,332,377,32,"above"],
  lead: ["Both PRs return to the lead", 942,296,306,116,"above"],
  "review-api": ["The API still needs review", 805,370,446,56,"below"],
  "review-web": ["The web change is approved", 804,370,447,94,"below"],

  "board-prompt": ["Ask for a dashboard in this thread", 293,666,589,105,"above"],
  "board-read": ["Read the checks on both PRs", 293,526,590,89,"above"],
  "board-write": ["Build and test the live page", 293,567,590,58,"above"],
  board: ["Filter to PRs that need review", 877,414,106,28,"left"],
  "board-filter": ["Open the API check summary", 820,524,186,25,"below"],
  "board-detail": ["One check is still running", 806,288,215,103,"left"],
  "board-done": ["The last check just passed", 806,288,215,103,"left"],
  "board-all": ["12 checks passed. One PR needs review.", 806,288,443,103,"above"],

  "plugin-prompt": ["Ask for a CSV diff plugin", 294,645,429,126,"above"],
  "plugin-build": ["Test with 38 rows in reverse order", 294,489,429,132,"above"],
  "plugin-ready": ["Open the + menu in any pane", 920,61,28,28,"below"],
  "plugin-menu": ["There’s your new plugin", 925,265,213,32,"left"],
  "plugin-open": ["Try two sample exports", 809,460,150,35,"above"],
  "plugin-inputs": ["Compare the two files", 1163,460,84,35,"below"],
  "plugin-rows": ["All 38 look different. Match by ID.", 1134,271,113,34,"left"],
  "plugin-match": ["Only one transaction changed", 809,531,438,48,"below"],
  "plugin-detail": ["May 6 became May 7", 809,615,438,42,"left"],

  "pr-entry": ["Open the failing PR", 941,294,307,44,"below"],
  pr: ["Find the failed check", 994,435,105,24,"below"],
  checks: ["Send it back to the same agent", 842,555,146,24,"below"],
  reproduce: ["Reproduce the CSV failure", 294,522,435,98,"above"],
  repair: ["The expected date is one day off", 294,548,435,74,"above"],
  push: ["10 tests passed. Push the fix.", 294,546,435,76,"above"],
  checking: ["Checks rerun on the same PR", 805,370,446,64,"below"],
  request: ["The API agent needs permission", 12,190,228,52,"right"],
  permission: ["Read the request in context", 350,499,137,30,"below"],
  context: ["Allow this test once", 822,448,105,31,"above"],
  approved: ["The API agent can continue", 12,190,228,52,"right"],
  fixed: ["All six checks passed", 811,434,435,34,"below"],

  "search-open": ["Ask across past threads", 148,119,983,34,"below"],
  query: ["Why 38 rows instead of 25?", 179,122,465,30,"below"],
  finding: ["Search the export threads", 155,172,372,64,"below"],
  answer: ["Follow a citation to its source", 1049,197,21,28,"above"],
  cite1: ["The table shows 25 rows per page", 592,300,535,91,"below"],
  cite2: ["The API returns the full date range", 592,300,535,91,"below"],
  cite3: ["The lead tested all 38 rows", 597,405,526,46,"below"],
  summary: ["25 on page one, 13 on page two", 595,201,530,92,"below"],
};
const screen = $(".screen"), callout = $("#callout"), outline = $("#outline"), cues = $("#cues");
let current = "lead";
function positionNote() {
  const [label,x,y,w,h,side] = notes[current];
  if (caption.textContent !== label) caption.textContent = label;
  if (screen.classList.contains("clean")) return;
  const width = screen.clientWidth, height = screen.clientHeight;
  const left=x*width/1280, top=y*height/800, wide=w*width/1280, high=h*height/800;
  Object.assign(outline.style, {left:left+"px",top:top+"px",width:wide+"px",height:high+"px"});
  const cw=caption.offsetWidth, ch=caption.offsetHeight;
  const middleX=left+wide/2, middleY=top+high/2, gap=width<480?10:15;
  const fitsLeft = left >= cw+gap+8, fitsRight = width-left-wide >= cw+gap+8;
  const beside = (side==="left" && fitsLeft) || (side==="right" && fitsRight);
  const above = top+high+gap+ch>height-7 || (side==="above" && top>gap+ch+7);
  const keep = (value,min,max) => Math.min(max,Math.max(min,value));
  const cx=keep(beside?(fitsLeft && side==="left"?left-cw-gap:left+wide+gap):middleX-cw/2,8,width-cw-8);
  // Keep the full list of clickable citations clear on phones.
  const below = (current.startsWith("cite") || current==="summary") && cx<width*572/1280
    ? Math.max(top+high+gap, height*550/800) : top+high+gap;
  const cy=keep(beside?middleY-ch/2:above?top-ch-gap:below,7,height-ch-7);
  caption.style.left = cx+"px";
  caption.style.top = cy+"px";
  caption.style.setProperty("--tip-x", (beside?(side==="left"?cw:0):keep(middleX-cx,16,cw-16))+"px");
  caption.style.setProperty("--tip-y", (beside?keep(middleY-cy,11,ch-11):above?ch:0)+"px");
}
cues.onclick = () => {
  const clean = screen.classList.toggle("clean");
  cues.setAttribute("aria-pressed", !clean);
  cues.title = clean ? "Show in-app cues" : "Hide in-app cues";
  positionNote();
};
new ResizeObserver(positionNote).observe(screen);

// Keep the frame fixed at its native proportions and the outgoing capture
// visible until the new one has decoded.
let request = 0, loading = false, failed = false;
async function present(key, description, instant, initial) {
  // Keep the last frame visible. Its successor owns neither the clock
  // nor the overlays until it can actually be drawn.
  loading = true;
  failed = false;
  screen.setAttribute("aria-busy","true");
  screen.classList.remove("failed");
  const ticket = ++request;
  const notice = setTimeout(() => {
    if (ticket === request) screen.classList.add("loading");
  }, 300);
  const img = await prepare(key);
  clearTimeout(notice);
  if (ticket !== request) return;
  loading = false;
  screen.removeAttribute("aria-busy");
  screen.classList.remove("loading");
  if (!img) {
    buffer.delete(key);
    failed = true;
    screen.classList.add("failed");
    pause();
    caption.textContent = "Couldn’t load this step. Press Play to retry.";
    return;
  }
  positionNote();
  callout.style.opacity = 1;
  if (!instant && !initial && motion) {
    callout.animate([{opacity:0},{opacity:1}],{duration:270,delay:360,fill:"backwards"});
  }
  const old = screenFrame.lastElementChild;
  buffer.delete(key);
  img.alt = description;
  img.draggable = false;
  if (old?.dataset.capture === key) {
    old.alt = description;
    return;
  }
  for (const previous of Array.from(screenFrame.children)) {
    previous.getAnimations().forEach(animation => animation.cancel());
    if (previous !== old) previous.remove();
  }
  screenFrame.append(img);
  // Mask the text in the same paint as the incoming frame, even on a
  // cold decode. Otherwise its complete text can flash before the typing.
  revealCapture();
  if (!old) return;
  old.setAttribute("aria-hidden","true");
  if (instant || !motion) {
    old.remove();
    return;
  }
  const ease = "cubic-bezier(.22,.68,.26,1)";
  const before = old.dataset.capture;
  const split = {
    work: ["live-api","live-web"], lead: ["review-api","review-web","thread-api","thread-web"],
    "pr-entry": ["pr"], "board-write":["board"],
  };
  const opens = split[before]?.includes(key);
  const closes = ["lead","board-prompt","work"].includes(key) &&
    ["thread-api","thread-web","review-api","review-web","live-api","live-web"].includes(before);
  const animations = [];
  let panel;
  if (opens || closes) {
    // Crop at the actual vertical divider, leaving the app frame fixed.
    const source = opens ? img : old;
    const breakAt = /^(thread|live)-/.test(source.dataset.capture) ? 760 : 782;
    panel = source.cloneNode();
    panel.setAttribute("aria-hidden","true");
    panel.style.clipPath = "inset(0 0 0 "+breakAt/12.8+"%)";
    panel.style.zIndex = 1;
    img.before(panel);
    if (opens) img.style.clipPath = "inset(0 "+(1280-breakAt)/12.8+"% 0 0)";
    const slide = [{transform:"translateX("+((1280-breakAt)/12.8)+"%)"},{transform:"translateX(0)"}];
    animations.push(panel.animate(opens ? slide : slide.reverse(),{duration:530,easing:ease,fill:"both"}));
  }
  // When a running command scrolls the thread, slide only the captured
  // transcript by its measured distance. The composer and PR stay in place.
  const scrolls = {
    "board-read": ["board-write", 900, 16],
    "plugin-prompt": ["plugin-build", 740, 235],
    reproduce: ["repair", 740, 36],
    repair: ["push", 740, 78],
  };
  if (scrolls[before]?.[0]===key) {
    const [,right,dy] = scrolls[before];
    panel = old.cloneNode();
    panel.setAttribute("aria-hidden","true");
    panel.style.zIndex = 1;
    img.before(panel);
    const crop = y => "inset("+y/8+"% "+(1280-right)/12.8+"% 22.5% 22.5%)";
    animations.push(panel.animate([
      {clipPath:crop(98),transform:"translateY(0)",opacity:1},
      {clipPath:crop(98+dy),transform:"translateY(-"+dy/8+"%)",opacity:0},
    ],{duration:490,easing:ease,fill:"both"}));
  }
  // Wipe the 38 bars in reading order as the comparison changes keys.
  if (before === "plugin-rows" && key === "plugin-match") {
    panel = old.cloneNode();
    panel.setAttribute("aria-hidden","true");
    panel.style.zIndex = 1;
    img.before(panel);
    const bars = x => "inset(50.5% 3.8% 44% "+x/12.8+"%)";
    animations.push(panel.animate([{clipPath:bars(825)},{clipPath:bars(1232)}],
      {duration:720,easing:ease,fill:"both"}));
  }
  animations.push(img.animate([{opacity:0},{opacity:1}],{duration:opens||closes?430:245,easing:ease}));
  await Promise.allSettled(animations.map(animation => animation.finished));
  img.style.clipPath = "";
  panel?.remove();
  old.remove();
}

// Reveal the text that WebKit rendered. The hidden portion is covered with
// a scanline from the surrounding field, never a re-typeset version of it.
// The last column holds gaps between glyphs (or rows), measured in the
// original 2× capture so the reveal never stops halfway through a letter.
const reveals = {
  "workspace": [
    [308,468,895,21,400,2730,false,[0,22,39,61,86,104,128,150,167,190,207,213,231,247,265,284,298,319,335,351,372,392,408,419,425,442,448,459,480,500,517,534,552,563,586,597,613,624,638,660,677,697,713,729,740,756,772,793,808,826,840,855,871,892,917,935,946,966,983,1005,1027,1043,1064,1078,1096,1110,1125,1141,1162,1189,1206,1227,1247,1265,1283,1295,1320,1336,1352,1372,1393,1409,1426,1446,1468,1485,1503,1523,1547,1570,1589,1601,1617,1633,1650,1670,1685,1702,1716,1731,1746,1762,1784]],
    [308,490,165,21,3130,545,false,[0,13,35,56,77,93,110,126,144,161,180,195,212,229,246,258,274,291,318]],
    [284,64,412,22,400,1280,false,[0,38,58,82,100,123,143,160,182,198,205,221,237,254,273,287,307,322,337,357,376,392,403,409,425,431,442,461,482,497,514,531,542,564,575,590,601,616,636,652,672,686,702,713,728,744,764,779,795,803,810,820]],
    [18,215,201,21,400,580,false,[0,42,64,89,108,132,154,172,195,213,219,237,254,272,291,306,328,343,360,389]],
    [18,237,201,21,980,560,false,[0,20,37,49,55,72,79,90,111,132,149,167,185,197,220,231,248,274,296,313,330,338,346,377]],
  ],
  "board-prompt": [
    [309,681,549,21,360,1920,false,[0,22,38,46,52,74,99,109,116,132,152,174,191,206,223,241,258,274,285,306,321,338,353,368,384,404,419,442,462,483,499,516,534,544,560,582,600,616,627,651,667,684,711,732,748,765,782,798,816,836,853,875,895,913,931,942,958,974,989,996,1012,1023,1044,1061,1088]],
    [309,704,310,20,2280,980,false,[0,9,26,41,70,90,105,112,118,129,147,161,183,200,223,243,258,278,306,322,338,353,372,383,390,397,408,429,445,462,480,500,515,530,546,553,569,592,608]],
  ],
  "plugin-prompt": [
    [307,662,346,20,320,1240,false,[0,26,42,49,56,78,107,129,152,178,195,220,241,248,274,295,302,319,337,344,361,374,393,409,425,453,475,504,519,531,547,568,583,599,622,641,662]],
    [307,684,396,20,1560,1450,false,[0,17,27,43,60,76,91,107,119,125,143,164,176,201,220,242,256,277,293,314,334,351,368,383,404,420,436,453,471,488,507,527,543,560,580,608,624,642,661,677,693,715,729,768]],
    [307,706,50,20,3010,190,false,[0,31,48,64,81]],
  ],
  "query": [
    [182,127,454,20,300,2040,false,[0,32,47,67,89,96,118,143,160,184,200,207,224,240,262,287,305,329,350,365,382,400,411,426,448,470,486,502,524,543,571,587,604,625,640,660,678,695,702,724,746,762,769,789,808,825,846,867,885,904]],
  ],
  "work": [
    [292,253,608,117,500,780,true,[0,46,130,179]],
    [294,393,604,137,1340,1300,true,[0,51,98,147,209]],
  ],
  "live-api": [
    [808,350,413,21,790,830,false,[0,13,19,34,52,69,85,101,116,135,148,163,181,199,213,228,244,253,266,285,300,316,331,347,353,367,378,388,398,406,432,445,459,472,483,489,503,522,544,558,572,587,602,621,645,650,660,678,698,770]],
    [808,371,370,21,1620,760,false,[0,16,25,40,54,68,82,96,106,112,128,142,159,172,191,209,224,239,254,271,284,299,312,326,339,354,372,394,410,432,441,456,471,477,492,508,522,540,559,574,584,602,621,636,651,666,680,687,722]],
  ],
  "board-read": [
    [292,528,595,87,640,1370,true,[0,53,116]],
  ],
  "live-web": [[808,332,413,40,740,1100,true,[0,40]]],
  "lead": [[294,393,604,177,400,2320,true,[0,52,98,153,192,245,298]]],
  "board-write": [[294,569,590,53,650,1510,true,[0,53]]],
  "plugin-build": [[294,490,429,132,450,2150,true,[0,56,114,162,211]]],
  "plugin-ready": [[294,544,429,78,430,1040,true,[0,44,101]]],
  "reproduce": [[294,527,429,90,480,1880,true,[0,54,116]]],
  "repair": [[294,548,429,74,650,1670,true,[0,45,92]]],
  "push": [[294,548,429,74,650,1620,true,[0,45,92]]],
  "answer": [
    [596,199,535,93,530,1080,true,[0,48,93,140]],
  ],
};
const masks = document.createElement("canvas");
masks.width = 2560;
masks.height = 1600;
masks.setAttribute("aria-hidden","true");
screenFrame.after(masks);
const mask = masks.getContext("2d");
let revealText = true;
let lastReveal = "";
const typing = new Set(["workspace","board-prompt","plugin-prompt","query"]);
function revealCapture() {
  const list = reveals[current];
  const img = screenFrame.lastElementChild;
  if (!list || !revealText || !motion || img?.dataset.capture !== current) {
    masks.hidden = true;
    return;
  }
  if (list.every(row => elapsed >= row[4]+row[5])) {
    masks.hidden = true;
    return;
  }
  // Most frames fall between two glyphs. Avoid uploading a new full-size
  // canvas unless the set of exposed pixels has actually changed.
  const stop = ([,,,,start,duration,,stops]) => Math.floor(clamp((elapsed-start)/duration)*stops.length);
  const state = current + ":" + list.map(stop).join(",");
  if (lastReveal === state && !masks.hidden) return;
  lastReveal = state;
  mask.clearRect(0,0,2560,1600);
  let covered = false;
  for (const row of list) {
    const [x,y,w,h,start,,vertical,stops] = row;
    const i = stop(row);
    if (i===stops.length) continue;
    const dx = vertical ? 0 : stops[i];
    const dy = vertical ? stops[i] : 0;
    mask.drawImage(img,2*x+dx,2*y-2,2*w-dx,1,2*x+dx,2*y+dy,2*w-dx,2*h-dy);
    if (typing.has(current) && elapsed >= start && (current !== "workspace" || y > 450)) {
      mask.fillStyle = "#b9d9ff";
      mask.fillRect(2*x+dx,2*y+3,3,2*h-6);
    }
    covered = true;
  }
  masks.hidden = !covered;
}

// Six seconds of the app's actual timers and working indicators at 6 fps.
// Each 20px row stores the changing regions side by side, at 2× resolution.
const activity = {
  reproduce: [[296,496,184],[450,633,120],[190,649,44],[190,579,44]],
  repair: [[296,460,184],[450,633,120],[190,649,44],[190,579,44],[618,599,100]],
  push: [[296,382,184],[450,633,120],[190,649,44],[190,579,44]],
  "plugin-build": [[296,460,184],[450,633,120],[190,649,44]],
  "board-read": [[296,496,184],[532,633,120],[190,649,44]],
  "board-write": [[296,480,184],[532,633,120],[190,649,44],[780,599,100]],
};
const counters = document.createElement("canvas");
counters.width = 2560;
counters.height = 1600;
counters.hidden = true;
counters.setAttribute("aria-hidden","true");
screenFrame.after(counters);
const context = counters.getContext("2d");
const strips = {};
let lastStrip, lastRow;
function updateActivity(key) {
  const strip = screenFrame.lastElementChild?.dataset.capture === key && strips[key];
  counters.hidden = !motion || !strip?.naturalWidth || elapsed < 310;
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

// Guide the eye to a result while it arrives, then move on to the next
// control. Read-only stops have no press. Keep the pointer off the text.
const waypoints = {
  workspace:[721,526], work:[718,375], "live-api":[1164,396], "live-web":[1184,389],
  "thread-api":[1147,385], "thread-web":[1150,370], lead:[1141,419],
  "review-api":[1135,441], "review-web":[1130,474],
  "board-prompt":[729,746], "board-read":[664,610], "board-write":[721,627],
  "board-detail":[992,384], "board-done":[947,386], "board-all":[1171,399],
  "plugin-prompt":[546,735], "plugin-build":[666,622], "plugin-ready":[626,583],
  "plugin-inputs":[1088,398], "plugin-rows":[1047,459], "plugin-match":[963,439],
  "plugin-detail":[1170,656], reproduce:[663,614], repair:[423,582],
  push:[550,583], checking:[1034,460], approved:[226,242], fixed:[1098,477],
  query:[684,172], finding:[520,232], answer:[1091,277],
  cite1:[1043,414], cite2:[1090,405], cite3:[1084,466], summary:[1042,304],
};
let entryClick = null;
function clickAt(i) {
  if (i < 0) return entryClick;
  return timeline[i][3];
}
function pointerAt(i) {
  for (; i >= 0; i--) {
    const dest = clickAt(i) || waypoints[timeline[i][0]];
    if (dest) return dest;
  }
  return entryClick || [545,389];
}

function glide([x,y], [toX,toY], t) {
  const progress = smooth(t);
  const arc = Math.sin(progress*Math.PI)*Math.min(42,Math.hypot(toX-x,toY-y)*.1);
  return [x+(toX-x)*progress, y+(toY-y)*progress-arc];
}

function movePointer() {
  updateActivity(current);
  const remaining = timeline[index][1] - elapsed;
  const from = pointerAt(index-1);
  const via = waypoints[current];
  const target = clickAt(index);
  // Start travelling as the control appears. On typing steps, move to
  // Send only after the last word. The motion follows the seek clock.
  const approach = via ? glide(from, via, (elapsed-240)/Math.min(1460,timeline[index][1]*.43)) : from;
  const travel = via ? Math.min(1290, timeline[index][1]*.39) : Math.min(2210,timeline[index][1]*.67);
  const [x,y] = target ? glide(approach, target, (travel+220-remaining)/travel) : approach;
  const release = clickAt(index-1) ? elapsed : Infinity;
  const press = target ? remaining : Infinity;
  const scale = 1 - .19*(1-smooth(Math.min(release,press)/140));
  const start = index === 0 && !entryClick ? smooth(elapsed/340) : 1;
  const end = index === timeline.length-1 && !clickAt(index) ? smooth(remaining/600) : 1;
  guide.style.opacity = start*end;
  guide.style.transform = `translate3d(${x*screenFrame.clientWidth/1280}px,${y*screenFrame.clientHeight/800}px,0) translate(-8%,-7%) scale(${scale})`;
  guide.style.setProperty("--pulse", (1-clamp(release/440))*.92);
  guide.style.setProperty("--ring", .4+smooth(release/440)*1.85);
}

function activate(name) {
  if (loading || failed) return;
  const running = !!frame;
  pause();
  if (tours[adjacent(1)][0][0] === name) setFlow(adjacent(1), clickAt(index));
  show(name);
  if (running || (motion && ["reproduce","finding","board-read","plugin-build","approved"].includes(name))) play();
  else revealText = false;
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

const seek = $("#seek"), speed = $("#speed");
const duration = () => timeline.reduce((sum,row) => sum+row[1],0);
let rate = 1, resume = false;
function updateMeter() {
  const total = duration();
  const position = poster ? 0 : timeline.slice(0,index).reduce((sum,row) => sum+row[1],elapsed);
  const progress = poster ? 0 : clamp(elapsed/timeline[index][1]);
  steps.children[index].style.setProperty("--progress",progress);
  seek.value = position;
  seek.parentElement.style.setProperty("--position",100*position/total+"%");
  const stamp = clock(position);
  if (time.dataset.stamp !== stamp || time.dataset.flow !== flow) {
    time.dataset.stamp = stamp;
    time.dataset.flow = flow;
    time.innerHTML = stamp+'<span class="total"> / '+clock(total)+'</span>';
  }
}

function show(name, initial=false, instant=false) {
  poster = initial;
  current = name;
  elapsed = 0;
  const stage = {"thread-web":"thread-api","live-web":"live-api"}[name] || name;
  index = timeline.findIndex(row => row[0] === stage);
  const description = stage===name ? timeline[index][2] : notes[name][0];
  counters.hidden = masks.hidden = true;
  revealText = !initial && !instant;
  callout.getAnimations().forEach(animation => animation.cancel());
  present(asset(name),description,instant,initial).then(() => {
    if (current===name && revealText) {
      revealCapture();
      updateActivity(name);
    }
  });
  const next = poster ? 0 : index+1;
  for (let i=next; i<next+(poster ? 1 : 2); i++) {
    const step = timeline[i] || tours[adjacent(1)][i-timeline.length];
    prepare(asset(step[0]), "low");
  }
  installTargets(name);
  Array.from(steps.children).forEach((el,i) => el.style.setProperty("--progress",!poster && i<index?1:0));
  seek.setAttribute("aria-valuetext",description);
  updateMeter();
}
function setToggle() {
  toggle.title = frame ? "Pause tour" : motion ? "Play tour" : "Play animated tour";
  toggle.setAttribute("aria-label",toggle.title);
  toggle.innerHTML = icon(frame ? "pause" : "play");
}
function pause(keepPointer=false) {
  cancelAnimationFrame(frame);
  frame = 0;
  if (!keepPointer) guide.style.opacity = 0;
  callout.style.opacity = 1;
  setToggle();
}
function play() {
  if (frame) return;
  motion = true;
  if (poster) show(timeline[0][0]);
  else if (failed) show(current);
  if (!elapsed) revealText = true;
  lastTick = performance.now();
  frame = requestAnimationFrame(tick);
  setToggle();
}
function tick(now) {
  if (loading) {
    lastTick = now;
    frame = requestAnimationFrame(tick);
    return;
  }
  elapsed += Math.min(85, Math.max(0,now-lastTick))*rate;
  lastTick = now;
  if (elapsed >= timeline[index][1]) {
    const over = elapsed - timeline[index][1];
    if (index === timeline.length-1) {
      setFlow(adjacent(1), clickAt(index));
      show(timeline[0][0]);
    } else {
      show(timeline[index+1][0]);
    }
    elapsed = over;
  }
  revealCapture();
  movePointer();
  updateMeter();
  if (motion) callout.style.opacity = smooth((timeline[index][1]-elapsed)/240);
  frame = requestAnimationFrame(tick);
}
function jump(name) {
  pause();
  show(name,false,true);
}
function setFlow(key, origin=null) {
  entryClick = origin;
  flow = key;
  timeline = tours[key];
  flows.forEach(button => button.setAttribute("aria-pressed",button.dataset.flow === key));
  seek.max = duration();
  steps.replaceChildren(...timeline.map(([,ms]) => {
    const bar = document.createElement("span");
    bar.style.flexGrow = ms;
    return bar;
  }));
}
function selectFlow(key) {
  pause();
  setFlow(key);
  show(timeline[0][0]);
  if (motion) play();
}
function step(delta) {
  const running = !!frame;
  let i = poster ? (delta>0 ? 0 : -1) : index+delta;
  if (i<0 || i>=timeline.length) {
    setFlow(adjacent(delta));
    i = delta>0 ? 0 : timeline.length-1;
  }
  pause();
  show(timeline[i][0]);
  if (running) play();
  else revealText = false;
}
$(".previous").onclick = () => step(-1);
$(".next").onclick = () => step(1);
speed.onclick = () => {
  rate = rate===1 ? 1.5 : rate===1.5 ? .75 : 1;
  speed.textContent = rate+"×";
  speed.setAttribute("aria-label","Playback speed "+rate+"×. Change speed");
};
seek.onpointerdown = () => { resume = !!frame; pause(); };
seek.oninput = () => {
  let offset = Math.min(Number(seek.value),duration()-1);
  let i=0;
  while (offset>=timeline[i][1]) offset-=timeline[i++][1];
  pause();
  if (poster || timeline[i][0]!==current) show(timeline[i][0],false,true);
  elapsed = offset;
  revealText = true;
  revealCapture();
  updateActivity(current);
  updateMeter();
};
function endSeek() {
  if (resume) play();
  resume = false;
}
seek.onchange = seek.onpointerup = seek.onpointercancel = endSeek;
flows.forEach(button => button.onclick = () => selectFlow(button.dataset.flow));
rail.onkeydown = event => {
  const i = flows.indexOf(event.target);
  const dest = {ArrowLeft:i-1,ArrowRight:i+1,Home:0,End:flows.length-1}[event.key];
  if (dest===undefined) return;
  event.preventDefault();
  const button = flows[(dest+flows.length)%flows.length];
  button.focus({preventScroll:true});
  selectFlow(button.dataset.flow);
};
$(".play-tour").onclick = () => {
  $("#tour").scrollIntoView({block:"start"});
  toggle.focus({preventScroll:true});
  play();
};
screen.onclick = event => { if (!event.target.closest("button")) toggle.click(); };
toggle.onclick = () => frame ? pause(true) : play();
document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
let started = false;
new IntersectionObserver(([entry]) => {
  if (!entry.isIntersecting) {
    if (frame) pause();
  } else if (entry.intersectionRatio>=.65 && !started) {
    started = true;
    if (poster && !reduced.matches) play();
  }
}, {threshold:[0,.65]}).observe(screen);
function motionPreference() {
  motion = !reduced.matches;
  $(".play-tour").firstChild.textContent = motion ? "Play tour" : "Play animation";
  if (!motion) {
    pause();
    masks.hidden = counters.hidden = true;
  }
  setToggle();
}
reduced.addEventListener("change", motionPreference);
motionPreference();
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

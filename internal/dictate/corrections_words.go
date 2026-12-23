package dictate

// The words corrections.go goes by. commonWords and closedWords are Hex's (short_terms.rs and
// correction_pairs.rs; MIT, see gui/frontend/public/HEX-LICENSE.md).

// closedWords hold a sentence together: none is a name, and none stands in a misheard one's place
// alone.
var closedWords = wordSet(`
	a all also am an and any are as at be been both but by can could did do does each either for from had has have he
	her here him his how i if in into is it its just may me might must my no nor not now of off on once one only onto or
	our out over she should so some such than that the their them then there these they this those through to too under
	until up upon us very was we were what when where which while who whom why will with without would yet you your`)

// commonWords are said all the time. A misheard form made of nothing else would be found in
// ordinary speech.
var commonWords = wordSet(`
	a about above across act actually add after again against age ago aid aim air all almost along already also always
	am among an and another any are area arm army around art as ask at away baby back bad bag ball band bank bar base
	bath be bear beat because bed been before behind being bell below belt best bet between bid big bill bird bit blow
	blue boat body bond bone book born boss both bowl box boy bring bug build burn bus busy but buy by cab call calm
	came camp can cap car card care case cash cast cat cell change chat check chip city clear close club coal coat code
	cold come cook cool cope copy core cost could course cow crew crop cry cup cut dad dark data date dawn day days dead
	deal dear debt deep deny desk dial did die diet dig dim dip dirt disc disk do does dog doing done door dose dot down
	draw drew drop dry dual due during dust duty each ear early earn ease east easy eat edge edit egg either else end
	enough era even ever every exit eye face fact fail fair fall fan far farm fast fat fate fear fed fee feed feel feet
	fell felt few file fill film find fine fire firm first fish fit five fix flat flew flow fly fog folk food foot for
	form fort found four fox free from fuel full fun fund fur gain game gap gas gate gave gear gene get gift girl give
	glad go goal goes going gold gone good got gray great grew grey group grow gulf gum gun guy gym had hair half hall
	ham hand hang hard harm has hat hate have he head hear heat held hello help hen her here hero hey hi high hill him
	hip hire his hit hold hole home hop hope host hot hour house how however hug huge human hung hunt hurt hut i iam ice
	idea if ill in inch info ink inn into iron is it item its jam jar jaw jet job join joy jug jump jury just keen keep
	kept key kick kid kind king knee knew know lack lady laid lake land lane large last late later law lay lead learn
	leave left leg less let lie life lift light like line link lip list little live load loan local lock log long look
	lose loss lost lot love low luck mad made mail main make male man many map mass may me meal mean meat meet men menu
	mere might mile milk mill mind mine miss mix mode mom money month mood moon more morning most move much mud must my
	name navy near neck need net never new news next nice night nine no none noon nor nose not note nothing now number
	of off often oil ok okay old on once one only onto open or oral order other our out over own pace pack pad page paid
	pain pair palm pan paper park part party pass past path pay peak pen people per person pet pick pie pig pin pink
	pipe pit place plan plant play please plot plug plus poem poet point poll pool poor pop port post pot power pull
	pure push put quit quite race rail rain rank rare rate raw read ready real really rear red rely rent rest rice rich
	rid ride right ring rise risk road rock rod role roll roof room root rope rose round row rub rule run rush sad safe
	said sake sale salt same sand save say sea seat second see seed seek seem seen self sell send sent set several shall
	she ship shop short shot should show shut sick side sign since sir sit site six size skin sky slip slow small snow
	so soft soil sold sole some something son song soon sort soul sound spell spot star start state stay step still stop
	story study such suit sum sun sure sync tab table tabs tail take tale talk tall tank tap tape task tax tea team tell
	ten tend term test text than thank thanks that the their them then there these they thin thing things think third
	this those though three through thus tide tie tier till time tiny tip to today toe together told toll tomorrow ton
	tone too took tool top tour town toy tree trip true try tune turn twin two type under unit until up upon us use used
	user uses using van vary vast very via view vote wage wait wake walk wall want war ward warm warn was wash water
	wave way ways we weak wear week well went were west wet what when where which while who whole whom why wide wife
	wild will win wind wine wing wire wise wish with without woman women won wood word wore work world worn would wrap
	write wrong yard yeah year years yes yesterday yet you young your zero zip zone`)

// calendarWords are changed for one another when a plan changes.
var calendarWords = wordSet(`
	monday tuesday wednesday thursday friday saturday sunday mon tue tues wed thu thurs fri sat sun
	january february march april may june july august september october november december
	jan feb mar apr jun jul aug sep sept oct nov dec spring summer autumn fall winter`)

// newWords are what the Mac's list does not have: English since 1934, when it was made, irregular
// forms ("became"), and short ways of writing. The jargon of names.go goes with them.
var newWords = wordSet(`
	addon admin affordance airline airlines airport airports aka allergies allergy allowlist alright analytics
	antibiotic antibiotics app apps arent arg args arose artwork asap astronaut asynchronous asynchronously ate auth
	autism auto avatar avatars awoke awoken babysit babysitter backend backlog backoff backslash backtick backticks
	backup baseline basename became began begun benchmark bent best better bit bitmap bitten bled blew blog blown
	boilerplate bool boolean bootstrap bore borne bought bound brainstorm brainstormed brainstorming brb breakpoint
	breakpoints bred briefing broke broken brought btw bugfix built builtin burger burgers burnout burnt byte bytes
	callback callout came cant cappuccino captcha carpool catalog caught cc changelog chatbot checkin checklist checkout
	checkpoint checksum checkup children chmod chose chosen clipboard clung cmd codec codepath codepaths colors commuter
	commuters compiler compilers concurrency config cookie cookies cooldown coordinator copypaste coulda couldnt
	countdown crept cron crosshair crypto customization cut cuz dashboard database datacenter dataset deadlock dealt
	debriefing debug debugger decrypt dedupe deliverable deliverables demo deploy desktop desktops detergent
	deterministically dev dialog didnt diff diffs dir dirs dna dns doc docs doctype doesnt dont download downloads drank
	drawn dreamt drew driven dropdown drove drunk dug dunno dyslexia eaten eg elder eldest email emoji encrypt endpoint
	enum env ergonomics espresso etc exe failover fallback fallen fallthrough farther fed feedback feet fell felt
	fieldset filename filenames finalize finalized fintech firewall firmware flashback fled flew flexbox flown flyout
	forbade forbidden forgave forgiven forgot forgotten fought found freelancer freelancers frontmatter froze frozen
	fullscreen further fyi gave geek geese genome genomic gif gigabyte gigabytes gimme given glob globs gmail gone gonna
	google goroutine goroutines gotcha gotta grapheme grew grown gym hack hackathon hacker hackers haiku halves
	handoff handover hardcode hashtag hasnt headerless heard heck held helicopter heredoc hes hey hi hid hidden hmm
	homepage hoodie hotfix hotkey http https huh hung hurt hype hyped hyperlink id idempotent idk ie ifdef iframe ill im
	imho imo impl inbox info infra init int internet intranet ish isnt iterator ive jeans jet jets jogging jpeg jpg
	kanban kbd kept keybinding keychain keymap keypress keyring keystroke keyword kilobyte kinda knelt knew knives known
	laid lain laptop laser lasers latte lattes lay layout leaderboard leant leapt learnt least leaves led left lemme
	lent less let lets lifecycle lifecycles lightbox linter lit lives livestream login logout lol longest lookup lookups
	lost lowercase lucide made malloc malware mapping mappings marketplace max maximize meant meetup megabyte megabytes
	memoize memoized men met meta mic mice microchip microsecond microwave middleware millisecond milliseconds min
	minimize misheard missile missiles mistook mockup modal monospace more most motel msg multi multiplayer
	multithreaded mutator mutators mute nah namespace namespaced nanosecond nerd netflix newline nondeterministic nope
	nowadays nuclear numeric nvm nylon offline offscreen ok okay omg online onscreen oops op optimization optimize
	optimizer ouch ourselves outage outsource outsourced outsourcing outta overcame overflow overheard overridden
	overrode overtook overwritten overwrote pagination paid partway pasta payload pdf penicillin people perf phew
	photoshop pic pics pixel pizza pizzas plastic plastics playlist pls plugin plz png podcast popover popup postmortem
	prefetch preload prioritize prioritized prod profiler proven proxy ps qa quickstart quit radar ran randomize rang
	reactor readonly readout realtime rebase reboot rec recap redis reload renderer reorg repro reread resize resync
	retweet rewritten rewrote ridden risen roadmap robot robotic robots rocket rockets rode rollback rollout rollover
	rose roundtrip rsvp runbook rung runtime said sandbox sang sank sat saw scalable scheduler schedulers scifi
	screenshot screenshots scrollbar searchable seen selfie selves semver sent serverless sewn shaken shelves shes shone
	shook shot shoulda shouldnt shown shrank shrunk sidebar signup slept slid slugify slung smartphone smartwatch
	smoothie snapshot sneakers softcover sold sorta sought sown spam spammer spat spec specs sped spelt spent spilt
	split spoilt spoke spoken sprang spreadsheet sprung spun stakeholder stakeholders standalone standup stank startup
	stat stats stole stolen stood stressful stringify strode struck stuck stung sublist sudo sung sunk supermarket sushi
	swam swept swollen swore sworn swum swung sync synchronous synth syscall taco tacos taken takeover tarball taught
	tbh teammate teardown teen teenager teenagers teens teeth telecom teleconference television terabyte thats
	themselves theyre theyve tho thought threw thrown thru thx timeline timeout toddler toddlers token tokenize
	tokenizer tokens told took toolbar tore torn touchpad touchscreen trackpad transistor transistors trod tv tweet txt
	typeahead typecheck typo typos ui unarchive undergone understood undertook underwent undid undo undone unicode
	uninstall unmute unpin untracked upheld upload uploads uppercase upsert upset uptime url urls username util utils
	vaccine vaccines vibe vibes viewport vlog voicemail vs wakeup wakeups walkthrough wanna wasnt webapp webcam webinar
	webpage website webview weekend weekends went wept werent weve whats whiteboard widget wifi wiki wildcard withdrawn
	withdrew withheld withstood wives wizard woke woken women won wont wore workaround workflow workout workouts
	workspace worn worse worst woulda wouldnt wound wove woven wow written wrote wrung yeah yep yoga youre yourselves
	yup zip zoom`)

// productNames are names in programming that people say all day. Whisper knows most of them, so one
// that it wrote is not nonsense: only another way to write the same sounds corrects it. Typed in
// the place of a word that sounds like it, one is meant. Those that are also English words (React,
// Rust, Celery) are left out.
var productNames = wordSet(`
	airtable airbnb algolia ansible anthropic argocd asana aws bigquery bitbucket bugsnag
	bytedance cassandra chatgpt chromium circleci clickhouse cloudflare cloudfront cockroachdb cohere coreml cpython cygwin
	databricks datadog debian deepseek deno devin digitalocean django docker dropbox duckdb dynamodb ebay ecmascript
	elasticsearch erlang esbuild eslint etcd fastapi fastify fedora ffmpeg figma firebase firefox
	freebsd gentoo ghostty github gitlab gitea golang grafana graphql groovy grpc hadoop haskell hashicorp heroku homebrew
	huggingface iphone ipad imac ios influxdb intellij istio jenkins jetbrains jira jotai jquery json jupyter kafka kibana kotlin kubectl kubernetes
	langchain laravel libghostty linux llvm lodash logseq macbook macos mapbox mariadb markdown matplotlib memcached minikube
	mixpanel mongodb mongoose mysql neovim netlify nextjs nginx nixos nodejs npm npx nvidia numpy nuxt okta ollama openai opencode
	opengl openssl openstack phpstorm playwright pnpm podman postgres postgresql posthog posix powershell prisma
	prometheus protobuf pulumi pycharm pydantic pytest pytorch qdrant qwen rabbitmq raycast redis redshift redux replit ripgrep
	rubocop ruff salesforce scipy shadcn shopify sidekiq solidjs solidity spotify sqlite
	supabase svelte sveltekit swiftui symfony tailwind tailscale tauri tensorflow terraform tmux trello twilio typescript typesense ubuntu
	unix valkey vercel vim vite vitess vitest vscode vue wails wasm webassembly webgl webgpu webkit webpack whatsapp wireguard xcode youtube zig zod
	zookeeper zsh zustand`)

// peopleNames are first and last names, cities and companies that the Mac's list does not have and
// Whisper writes well: one that it wrote is somebody else, not a word misheard.
var peopleNames = wordSet(`
	aarhus abuja accenture accra adams addis adeyemi adidas agnieszka aguilar ahmad aiden airbus aisha ajay akira
	alessandro alexei alexey ali alina almeida alvarez ameer amit anand anant anders andersson andrei andres andrey
	andrzej anja artem arun ashley ashok asics atlassian auckland audi banerjee bangalore barclays barnes bartosz basel
	bauer beijing beirut bengaluru bennett bergen bilbao bjorn bmw boeing bratislava braun brisbane brno brooks bruges
	bryant bucharest budapest bui bulma busan cai caitlin calgary camila camille campbell cao capgemini carvalho
	casablanca castillo castro chatterjee chaudhary chavez chelsea chengdu chennai cheung chiara chidi chinedu choi
	chowdhury ciara citi citibank clarke cody coleman colombo connor cooke copenhagen cruz dallas daniela davis deepak
	delgado deloitte deng denver desai dhaka diaz dimitri dimitris dinesh divya dmitri dmitry doha dresden dubai dubois
	durand dusseldorf easyjet edmonton edwardes edwards eindhoven ekaterina elena elisa emeka eriksson esposito evans
	facebook fargate federico feng ferrari ferreira fischer francesco frankfurt fuchs gabriela ganesh gao garcia gdansk
	giorgos giulia gomes gomez gonzales gonzalez google gothenburg graz greco grzegorz guangzhou guo gupta gustav
	gustavo gutierrez guzman hailey haley hamburg hana hannah hannover hanoi hanover hansen haruki hassan hayes heike
	helsinki henderson henrik hernandez herrera hetzner hiroshi hoffmann hofmann hossam houston hsbc huang hussein
	hyderabad hyundai ibrahim ignacio igor ikea incheon ines instagram irina islamabad ismail ivanov iyer jakarta jakub
	jamal jamil jang jansen janssen javier jeddah jenkins jens jensen jiang jimenez joao joaquin johannesburg johansson
	johnson jung jurgen kaitlyn kamal kampala karachi karan kareem karim karlsson katarzyna kathmandu katja kato kavita
	kayla keira keller kelsey kenji khaled khalid kia kiera kiev kira kirill klein kobayashi kofi kolkata kostas
	kowalczyk kowalski kozlov kpmg krakow krause kristoffer kruger kumar kuznetsov kwame kwon kyiv kyoto lagos lahore
	lange larsen lauren layla le lefebvre lego lehmann leipzig lerato leroy liam lille linkedin liu ljubljana lodz logan
	lopez luca lucas lufthansa lviv mackenzie madison magda maier malgorzata malmo manish manon marcus mariam marino
	marseille marta martina martins maryam mastercard mateo mathias mathieu matteo mauricio mckinsey megan meghan mehta
	meier melbourne mendez mendoza menon mensah meyer mia michal microsoft mikhail minsk mohamed mohammed montreal
	morales moreau moreno moritz mueller muhammad mukherjee mumbai munoz myers mypy nadia nagoya nairobi nakamura nantes
	naples natasha neha neumann ngozi nielsen nike nikhil niklas nikon nikos nilsson nissan noor nour novak nowak
	nuremberg nuxt oakland okafor okonkwo oksana oliveira olsen oluwaseun orlov ortiz osaka oslo papadopoulos patterson
	paulo pavel pavlov pawel paypal pena peng pepsi perez perth petersen peterson petra petrov pham phan philips
	phillips pinterest polars pooja popov porsche portland powell poznan prague pretoria priya pune pyotr pyright quebec
	rakesh ramda ramirez ramos rao rashid reddit reebok revolut reyes reykjavik ribeiro ricci richardson richter riga
	rios rivera riya riyadh roberts robinson rocha rodriguez rogers rohit romano romanov rossi rotterdam roux ruiz russo
	ryan ryanair saigon salazar salzburg sameer samsung sanchez santander sapporo sasaki sato satoshi schafer schmidt
	schmitt schroder schultz schulz seattle seoul sergey seville sharma shaun shenzhen shreya siemens silke simmons
	singapore sinha sipho smirnov sneha sokolov sony soto souza steffen stockholm stuttgart subaru sullivan sunita
	suzuki sven svensson svetlana sydney sylvain taichung taipei takahashi takeshi tallinn tampa tanja tarek tariq tarun
	tatiana tehran tesla thabo thiago thompson thomson tian tiktok tokyo tomasz torres toulouse toyota tucson tulsa
	tunde tunis turin umar unilever uwe valentina vancouver vargas varun vasquez verma vikram vilnius vogel volkov
	volkswagen volvo wagner wallace watanabe watson williams williamson winnipeg wojciech woods wroclaw xiao xie ximena
	xu yamada yamamoto yasmin yasmine yiannis yoon yoshida yousef youssef yuko yulia yuri yusuf zagreb zainab zbigniew
	zeng zhang zhao zheng zhou zhu zimmermann zoe zoey zola zurich`)

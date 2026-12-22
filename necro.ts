// The Necromancer's March — a third action-combat spinoff of The Light-Bringer.
//
// A thematic INVERSION of the parent. Where the lightbringer kindled houses, the
// necromancer DESECRATES graves to raise an army of the dead and overruns a
// village defended by knights. You walk a hooded commander through one of the
// villages this generator lays out; standing near an open grave RAISES skeleton
// minions (paid for with souls). The minions follow you and auto-target the
// nearest knight; the knights defend their posts and fight back against both your
// horde and you. Razing the houses desecrates them and HEALS your horde — the
// inversion of the parent's lit-dwelling vigil. Clear every knight and the
// village is overrun; lose your own HP and you fall.
//
// This file is deliberately self-contained as a TS MODULE (it ends with
// `export {};`) so its top-level names (W, render, start, LEVELS, …) are
// module-scoped and never collide with app.ts (a classic global script) or its
// sibling pentagram.ts. The page loads it with <script type="module">; the test
// loads it via dynamic import(). The simulation is pure and headless (NecroState
// in, mutation out); the render pass only reads it — the same split that lets
// smoke-test.mjs/pentagram-test.mjs drive the others lets necro-test.mjs drive
// this. Sections below:
//   Types -> Tuning -> Villages -> Arena generation -> March sim -> Sprites ->
//   Render -> Game shell -> Legacy -> SW + test seam.

// ---------- Types ----------

// Patrol POSTS are a placement role for the knights (where they muster), NOT a
// node kind — so the kinds are the pure village fabric.
type NodeKind = "house" | "well" | "altar" | "grave";
type Phase = "march" | "won" | "lost";

// A knight guards its post until the necromancer or a minion comes near, then
// engages. A minion follows the necromancer until a knight is in reach, then
// attacks. Aggro is sticky once roused.
type KnightState = "guard" | "engage";
type MinionState = "follow" | "attack";

// The battlefield is dressed from a village's nodes. A house can be `desecrated`
// (razed — the inversion of the parent's `lit`); held long enough it `risen`s into
// a bone-totem ally emitter (inversion of `awoke`). A knight can `reconsecrate` a
// desecrated house (re-bless it), scarring the ground so it can't be razed again
// for a while (inversion of the snuff scar). A grave carries a finite number of
// `raisesLeft` until `graveSpent`; an altar carries a one-shot burst until `spent`.
// All of these are live-play state — never persisted.
interface ArenaNode {
  x: number; y: number; kind: NodeKind;
  desecrated?: boolean; // a house razed by the horde (inversion of dwelling `lit`)
  desecAt?: number;     // s.elapsed when it was razed (ages toward rising)
  risen?: boolean;      // a razed house that held long enough — now a bone-totem
  reconsecrated?: number; // a re-blessed house's scar: s.elapsed it bars re-desecration to
  raisesLeft?: number;  // raises a grave still holds (counts down to graveSpent)
  graveSpent?: boolean; // a grave emptied of its dead
  spent?: boolean;      // an altar whose one-shot blood-burst has fired
}

// A line segment strung between two posts. Barricades are walls (block bodies,
// capsule-collision); causeways are open lanes (the necromancer runs swift along
// them). Both are pure geometry, woven from node positions at build.
interface Segment { x1: number; y1: number; x2: number; y2: number }

// The necromancer — the commander.
interface Hero {
  x: number; y: number; vx: number; vy: number;
  hp: number; maxHp: number;
  hurt: number; // remaining i-frame ms after a knight's blow (0 = vulnerable)
  charge: number; // 0..1 — how fully the raising-pentagram is inscribed (ramps while still)
  overcharge: number; // 0..1 — banked past a full inscription (stand still longer); empowers the next raise
  frenzyUntil: number; // s.elapsed until which the horde is frenzied (gathered a death-mote); 0 = none
  angle: number;  // the sigil's slow cosmetic spin, in degrees
}

// A raised skeleton minion — the horde. Follows the necromancer until a knight is
// in reach, then closes and swings. Frail individually; lethal as a swarm.
interface Minion {
  x: number; y: number; vx: number; vy: number;
  hp: number; maxHp: number;
  dead: boolean;
  state: MinionState;
  targetIdx: number; // index into s.knights of its current quarry (-1 = none)
  attackCd: number;  // ms until it can swing again
  hit: number;       // s.elapsed time until which it flashes from a fresh blow
  bornAt: number;    // s.elapsed it was raised (for the spawn flourish)
  variant: string;   // the raising-rite that called it up — its skeleton kind (RaiseType id)
  champion?: boolean; // raised by an overcharged sigil: bigger, tougher, harder-hitting (CHAMPION_*)
}

// A village knight — the watch, inverted. Guards its post (wandering on a leash)
// until a threat (the necromancer OR a minion) comes within aggro, then engages,
// targeting the nearest threat and swinging on a cooldown. Mirror of pentagram's
// Shade, with the role flipped: it fights an army, not a lone hero.
interface Knight {
  x: number; y: number; vx: number; vy: number;
  hp: number; maxHp: number;
  dead: boolean;
  state: KnightState;
  wanderAngle: number;
  wanderTimer: number;
  homeX: number; homeY: number; // its post anchor (the leash centre)
  attackCd: number;             // ms until it can swing again
  hit: number;                  // s.elapsed time until which it flashes from a blow
  captain?: boolean;            // a stouter knight: more hp, bites harder
  priest?: boolean;             // a chantry priest: doesn't melee — channels mana, then
                                // smites one skeleton dead, and must recharge (see stepKnights)
  mana?: number;                // 0..1 — a priest's holy charge toward its next smite
  smiteUntil?: number;          // a priest mid-rite: s.elapsed deadline its locked smite lands (the windup telegraph)
  smiteTarget?: Minion | null;  // the skeleton its building smite is aimed at (re-checked each frame)
  crossbow?: boolean;           // a crossbowman: doesn't melee — holds a standoff and looses bolts (see stepKnights)
  shootCd?: number;             // a crossbowman's ms until it can loose its next bolt
  banner?: boolean;             // a standard-bearer: rallies the watch around it (an aura, see stepKnights)
  rallied?: boolean;            // transient (per-frame): within a living banner's rally this frame — never persisted
  mender?: boolean;             // a chaplain-mender: doesn't melee — holds a standoff and heals the most-wounded knight
  mending?: boolean;            // transient (per-frame): channelling a heal this frame (for the render beam)
  mendX?: number; mendY?: number; // transient: the knight it is mending (beam endpoint), set when mending
  paladin?: boolean;            // a paladin: a melee wall with flat per-hit armour (see hurtKnight)
  marshal?: boolean;            // a marshal: melees, but periodically charges in a straight-line dash (see stepKnights)
  chargeCd?: number;            // a marshal's ms until it can charge again
  chargeMs?: number;            // a marshal's ms remaining in the current charge dash (>0 ⇒ charging)
  chargeDx?: number; chargeDy?: number; // a marshal's locked charge heading
}

// FX, drawn then faded — never persisted. A Raise is the bone-burst ring on a
// raise; a Wisp is a soul mote a slain knight drops; a Smite is the holy flash
// where a priest's mana struck a skeleton dead.
interface Raise { x: number; y: number; r: number; until: number }
interface Wisp { x: number; y: number; until: number }
interface Smite { x: number; y: number; until: number }
// A death-mote — a rarer, hotter drop than a soul-wisp. Gathering it (walk over it)
// does not feed souls; it sets the horde alight: a brief frenzy (haste + bite).
interface Mote { x: number; y: number; until: number }
// A death-miasma — the cloud a fallen Plague skeleton bursts into; it gnaws the
// knights standing in it each frame until it fades (the rite's on-death power).
interface Miasma { x: number; y: number; r: number; until: number }
// A crossbowman's loosed bolt — a travelling projectile (Necro's only one). It
// flies straight, is stopped by the first body it strikes (hero or skeleton) or
// by a barricade, and expires on its TTL. Dodgeable, unlike a priest's hitscan.
interface Bolt { x: number; y: number; vx: number; vy: number; dmg: number; until: number }

interface NecroState {
  level: LevelDef;
  w: number; h: number;
  scenery: ArenaNode[];
  solids: ArenaNode[];   // scenery the bodies can't pass (wells + altars)
  graves: ArenaNode[];   // cached open graves (the raise sites)
  barricades: Segment[]; // walls the bodies must weave around
  causeways: Segment[];  // open lanes the necromancer runs swift along
  hero: Hero;            // the necromancer
  rite: RaiseType;       // the equipped raising-rite (resolved from the legacy at build)
  perk: NecroPerk;       // the equipped perk (resolved from the legacy at build)
  perkMods: PerkMods;    // the equipped perk's resolved modifier bundle (read at a handful of sites)
  souls: number;         // the raise resource
  soulRegen: number;     // ms accumulator for the patient soul-seep (transient, not saved)
  minions: Minion[];
  knights: Knight[];
  wisps: Wisp[];         // gatherable soul motes dropped by slain knights
  motes: Mote[];         // gatherable death-motes (frenzy on pickup)
  miasmas: Miasma[];     // lingering plague clouds from fallen Plague skeletons
  raises: Raise[];       // fading bone-burst rings (cosmetic)
  smites: Smite[];       // fading holy flashes where a priest unmade a skeleton
  bolts: Bolt[];         // crossbowmen's loosed bolts in flight (the only projectiles)
  fervor: number;        // 0..1 terror — the kill-streak (ramps horde bite & hero stride)
  fervorUntil: number;   // s.elapsed the streak window stays open to (then it drains)
  tollNext: number;      // s.elapsed at which the village horn next sounds
  tolls: number;         // horns so far this march (each musters a bigger cohort)
  tollFlash: number;     // s.elapsed until which the fresh horn reads on screen
  elapsed: number;       // ms since the march began (clear time)
  kills: number;         // knights felled
  hits: number;          // times a knight has landed a blow on the necromancer
  total: number;         // the finite host: defeat them all to win
  housesTotal: number;   // standing houses the village began with
  desecCount: number;    // houses razed right now (secondary objective)
  reconsecrated: number; // houses the watch has re-blessed this march
  raisedTotal: number;   // minions raised across the whole march
  seed: number;          // the arena's build seed — the duel token's heart
  killTimes: number[];   // ms timestamp of every knight felled, in order — my echo
  rival?: DuelRun;       // the challenger's echo, when this march answers a duel
  phase: Phase;
}

interface Move { x: number; y: number } // normalized input vector, -1..1 each

// ---------- Tuning ----------
// The design surface. Balance changes should be constant changes here, the same
// ethos as app.ts/pentagram.ts's tuning block.

const W = 1500;
const H = 2000;

// The necromancer.
const HERO_SPEED = 248;          // travel, world units per second
const HERO_RADIUS = 16;
const HERO_HP = 110;
const HERO_IFRAMES_MS = 700;     // grace after a blow, no further damage
const HERO_KNOCKBACK = 60;       // units the necromancer is shoved back by a blow

// Souls — the raise economy. A march begins with SOUL_START; each grave near you,
// off cooldown, with raises left and souls to spend, raises a handful of minions.
// Souls flow from three sources so a grave rarely sits useless: felling a knight,
// razing a house (desecration feeds the carrier), and a slow patient seep that
// trickles a floor of souls back when you run dry (so you can always raise again).
const SOUL_START = 9;
const RAISE_COST = 2;            // souls per raise pulse from a grave
const RAISE_MIN = 1;             // skeletons raised per pulse (low)
const RAISE_MAX = 3;             // …and high (inclusive)
const GRAVE_REACH = 70;          // necromancer centre within this (+grave radius) raises
const GRAVE_RADIUS = 18;         // a grave's footprint (for the reach test)
const GRAVE_RAISES = 5;          // raise pulses a grave holds before it is spent
const GRAVE_COOLDOWN_MS = 900;   // ms between raise pulses from one grave
const SOUL_PER_KILL = 1;         // souls a felled knight grants directly
const SOUL_PER_RAZE = 1;         // souls a razed house feeds the carrier (the snowball)
const SOUL_REGEN_MS = 2200;      // the patient seep: one soul per this long…
const SOUL_REGEN_TO = 5;         // …but only while below this floor (never a fountain)

// The raising-pentagram — the necromancer's sigil and the gate on every raise.
// Standing still inscribes it (charge ramps to 1); marching lets it fade. The dead
// rise ONLY beneath a sufficiently-inscribed sigil (stepRaise gates on PENTA_RAISE_AT),
// so a raise is a deliberate stand over a grave — not something you do on the run.
// Mirror of the Burning Vigil's stand-still pentagram, inverted from smiting to raising.
const HERO_STILL_MAXSPEED = 40;  // travel slower than this (units/s) to inscribe
const PENTA_CHARGE_MS = 420;     // time stationary to fully inscribe (and to fade)
const PENTA_RAISE_AT = 0.6;      // the sigil raises the dead once at least this inscribed
const PENTA_RADIUS = 64;         // the sigil's drawn reach around the necromancer
const PENTA_SPIN = 0.05;         // degrees of sigil rotation per ms (cosmetic)

// Overcharge — the risk/reward on the core verb. Standing still PAST a full
// inscription banks an overcharge (0→1 over PENTA_OVERCHARGE_MS); any movement
// spends it back to nothing, same as charge fade. When the next raise pulse fires
// with a full overcharge AND souls to spare, it is empowered: it raises one extra
// CHAMPION skeleton (bigger, tougher, harder-hitting) and resets the overcharge. So
// the deeper play is to hold the stand longer over a grave — more power, more exposure.
const PENTA_OVERCHARGE_MS = 700;     // time past a full inscription to bank one overcharge
const OVERCHARGE_EXTRA_COST = 3;     // extra souls an empowered (champion) raise spends
const CHAMPION_HP_MUL = 2.6;         // a champion skeleton's hp × the rite's raised hp
const CHAMPION_DMG_MUL = 1.7;        // …its swing damage × the rite's raised damage
const CHAMPION_SIZE_MUL = 1.5;       // …its draw size × the rite's skeleton size

// Death-motes & frenzy — the snowball's heartbeat (mirror of the Vigil's ember
// motes, inverted to a horde buff). A felled knight may drop a hot death-mote
// (rarer than a soul-wisp, and separate from it); gathering it — just walk over it —
// sets the WHOLE horde alight for a short frenzy: faster swings and a harder bite.
// Rewards wading into the press rather than turtling at range.
const MOTE_DROP_CHANCE = 0.18;   // fraction of kills that leave a death-mote (rarer than a wisp)
const MOTE_TTL_MS = 6000;        // how long a death-mote waits to be gathered
const MOTE_RADIUS = 18;          // gather reach (over and above the hero's radius)
const FRENZY_MS = 3500;          // how long a gathered mote keeps the horde frenzied
const FRENZY_HASTE = 0.7;        // a frenzied minion's swing cooldown × this (faster)
const FRENZY_DMG_MUL = 1.3;      // …and its swing damage × this (harder)

// ---- The march's heartbeat (the family's engagement redesign, ported) ----
// THE MUSTER — the watch's horn (the Vigil's Tolling, heard from the defenders'
// side). On a cadence the village horn sounds: the cohort of GUARDING knights
// nearest the necromancer rouses and marches on him — the war comes to you
// instead of waiting at its post to be walked to. Each horn musters a bigger
// cohort and the cadence shortens as the watch thins, so a march accelerates
// toward its end instead of petering into a hunt for the last posts.
const TOLL_FIRST_MS = 18000;     // quiet grace before the first horn
const TOLL_INTERVAL_MS = 14000;  // base gap between horns…
const TOLL_ACCEL = 0.6;          // …shaved by up to this fraction as the watch thins
const TOLL_ROUSE_BASE = 2;       // knights mustered by the first horn (a knight is far
const TOLL_ROUSE_GROWTH = 1;     //   deadlier than a shade — smaller cohorts than the Vigil's)
const TOLL_FLASH_MS = 1400;      // how long the horn's cry reads on screen

// TERROR — the kill-streak (the Vigil's fervor, inverted onto the horde). Every
// knight felled in quick succession spreads terror through the village: the
// horde bites harder and the necromancer strides faster — until the window
// lapses and the watch steadies itself. Rewards pressing the rout.
const FERVOR_PER_KILL = 0.25;    // meter gained per felled knight (they die slower
const FERVOR_WINDOW_MS = 6000;   //   than shades, so a kill counts more, held longer)
const FERVOR_DECAY_MS = 1500;    // a lapsed streak drains full→empty this fast
const FERVOR_DMG = 0.4;          // minion swing ×(1 + this × terror)
const FERVOR_SPEED = 0.15;       // necromancer speed ×(1 + this × terror)

// Plague Rite — a rite power (see RaiseType.power). A felled Plague skeleton bursts
// into a lingering death-miasma that gnaws the knights standing in it every frame
// until it fades, so the watch is punished for killing the horde. Autonomous, like a
// totem pulse; damage routes through hurtKnight so paladin armour still holds.
const PLAGUE_CLOUD_MS = 2600;    // how long a death-miasma lingers
const PLAGUE_CLOUD_R = 70;       // its radius
const PLAGUE_CLOUD_DPS = 22;     // damage per second to knights inside it

// ---------- Raising-rites (unlockable pentagrams) ----------
// Each rite is a different pentagram that calls up a different skeleton kind: a
// stat lean over the base MINION_* / raise tuning, plus its own sigil and bone
// hues so it reads at a glance. Mirror of the Burning Vigil's unlockable sigils,
// inverted — there the sigil shaped the smite, here it shapes the dead it raises.
// "The Common Grave" is the steady starter (cost 0, always owned); the rest cost
// relics, banked from marches. This roster is the design surface for progression.
// A rite's passive power, mirror of the Vigil's PentaPower. "none" is a plain
// stat-lean; "plague" bursts a damaging miasma when one of its dead falls;
// "colossus" raises a single towering minion instead of a host. Powers fire
// automatically — the only choice is which rite to equip (no in-march input).
type PowerKind = "none" | "plague" | "colossus";

interface RaiseType {
  id: string; name: string; desc: string; cost: number;
  hpMul: number;     // raised skeleton's hp     × MINION_HP
  speedMul: number;  // …its travel speed        × MINION_SPEED
  dmgMul: number;    // …its swing damage         × MINION_DMG
  countBonus: number; // extra skeletons per raise pulse (added to RAISE_MIN..MAX)
  soulMul: number;   // souls per raise pulse     × RAISE_COST (rounded, ≥1)
  chargeMul: number; // inscribe time             × PENTA_CHARGE_MS (a slower sigil)
  power: PowerKind;  // the rite's passive on-raise/on-death behaviour
  size: number;      // the skeleton's draw size (px)
  ring: string;      // the pentagram's signature glow/ring hue
  star: string;      // the pentagram's star-stroke hue
  bone: string;      // the skeleton's bone tint (procedural fallback)
  sprite: string;    // the skeleton's art (art/<sprite>.png); falls back to "skeleton"
}

const RAISE_TYPES: RaiseType[] = [
  {
    id: "grave", name: "The Common Grave", cost: 0,
    desc: "The plain rite you began with — footsoldiers of the dead. Even bone, even bite.",
    hpMul: 1, speedMul: 1, dmgMul: 1, countBonus: 0, soulMul: 1, chargeMul: 1, power: "none",
    size: 30, ring: "#7affb0", star: "#d8ffe6", bone: "#e8efd8", sprite: "skeleton",
  },
  {
    id: "barrow", name: "The Barrow-Wall", cost: 120,
    desc: "Raises bone-brutes — slow, heavy, hard-hitting, and dear in souls. A wall of the dead that does not break.",
    hpMul: 2.0, speedMul: 0.72, dmgMul: 1.6, countBonus: 0, soulMul: 1.5, chargeMul: 1.18, power: "none",
    size: 40, ring: "#ffd36a", star: "#fff0b0", bone: "#ded2a0", sprite: "skeleton-brute",
  },
  {
    id: "cairn", name: "The Quick Cairn", cost: 160,
    desc: "Raises wights — frail and fleeting, but they swarm: a fast sigil that calls up more for less.",
    hpMul: 0.6, speedMul: 1.5, dmgMul: 0.8, countBonus: 2, soulMul: 1, chargeMul: 0.72, power: "none",
    size: 24, ring: "#8affd8", star: "#d8fff0", bone: "#dffff0", sprite: "skeleton-wight",
  },
  {
    id: "gallows", name: "The Gallows Rite", cost: 240,
    desc: "Raises revenants — swift, tough, and cruel, but a slow sigil and dear in souls. The capstone of the craft.",
    hpMul: 1.6, speedMul: 1.18, dmgMul: 1.4, countBonus: 0, soulMul: 1.5, chargeMul: 1.12, power: "none",
    size: 34, ring: "#c08aff", star: "#f0d8ff", bone: "#cdb8ff", sprite: "skeleton-revenant",
  },
  {
    id: "plague", name: "The Plague Pit", cost: 200,
    desc: "Raises plague-dead — and when one falls it bursts into a gnawing miasma that rots the watch where it stood. Death that punishes the killing.",
    hpMul: 0.9, speedMul: 1.05, dmgMul: 0.9, countBonus: 1, soulMul: 1.2, chargeMul: 1, power: "plague",
    size: 28, ring: "#9bd84a", star: "#dfffa0", bone: "#c6d49a", sprite: "skeleton",
  },
  {
    id: "colossus", name: "The Bone Colossus", cost: 280,
    desc: "Raises no host but a single horror — one towering bone-colossus, slow and dear, that wades through the watch and does not fall easily.",
    hpMul: 4.0, speedMul: 0.62, dmgMul: 2.2, countBonus: 0, soulMul: 2.0, chargeMul: 1.25, power: "colossus",
    size: 50, ring: "#d0743a", star: "#ffd0a0", bone: "#d8b48a", sprite: "skeleton-brute",
  },
];

function raiseTypeById(id: string): RaiseType {
  return RAISE_TYPES.find((t) => t.id === id) || RAISE_TYPES[0];
}

// ---------- Perks (the necromancer's craft) ----------
// One equipped perk per march bends the carrier's own dials a little — a passive
// build choice made once at the picker, never an in-march input. Mirror of the
// parent's perk catalog and the Vigil's sigil shop, bought with the same relics that
// buy rites. "No Pact" is always owned and the default; the rest cost relics. Each
// perk's `mods` are merged over PERK_DEFAULTS into a bundle read at a few sim sites.
interface PerkMods {
  soulStart: number;      // + souls a march begins with
  soulRegenTo: number;    // + the soul-seep floor (the trickle climbs back up to this)
  minionSpeedMul: number; // × minion travel speed
  desecHealMul: number;   // × the horde-heal a razed house grants
  soulPerRaze: number;    // + souls a razed house feeds the carrier
}
interface NecroPerk { id: string; name: string; desc: string; cost: number; mods: Partial<PerkMods> }

const PERK_DEFAULTS: PerkMods = {
  soulStart: 0, soulRegenTo: 0, minionSpeedMul: 1, desecHealMul: 1, soulPerRaze: 0,
};

const PERKS: NecroPerk[] = [
  {
    id: "none", name: "No Pact", cost: 0,
    desc: "The bare craft — no bargain struck. Raise and rule on your own strength alone.",
    mods: {},
  },
  {
    id: "gravecaller", name: "Gravecaller", cost: 120,
    desc: "You begin with the dead already stirring — more souls in hand, and a deeper well the seep climbs back to.",
    mods: { soulStart: 3, soulRegenTo: 1 },
  },
  {
    id: "swift", name: "Swift Dead", cost: 160,
    desc: "Your skeletons run with an unnatural quickness — they reach the watch before it can form a line.",
    mods: { minionSpeedMul: 1.18 },
  },
  {
    id: "carrion", name: "Carrion Feast", cost: 240,
    desc: "Every razed house gluts the horde — a stronger mend across the dead, and an extra soul wrung from the ruin.",
    mods: { desecHealMul: 1.6, soulPerRaze: 1 },
  },
];

function perkById(id: string): NecroPerk {
  return PERKS.find((p) => p.id === id) || PERKS[0];
}
function perkMods(p: NecroPerk): PerkMods {
  return { ...PERK_DEFAULTS, ...p.mods };
}

const WISP_DROP_CHANCE = 0.5;    // fraction of kills that leave a gatherable wisp
const WISP_SOULS = 1;            // souls a gathered wisp grants
const WISP_TTL_MS = 7000;        // how long a wisp waits to be gathered
const WISP_RADIUS = 18;          // gather reach (over and above the hero's radius)

// The minions (skeletons).
const MINION_HP = 26;
const MINION_SPEED = 150;        // travel, units per second
const MINION_RADIUS = 13;
const MINION_DMG = 11;           // damage per swing to a knight
const MINION_ATTACK_CD = 620;    // ms between a minion's swings
const MINION_ATTACK_REACH = 16;  // a minion within this (+radii) of a knight can swing
const MINION_SEP = 26;           // minions push apart within this, so they swarm
const MINION_FOLLOW_DIST = 64;   // a follower trails the necromancer, stopping at this
const MINION_AGGRO = 340;        // a knight within this of a minion becomes its quarry
const MINION_CAP = 40;           // the most minions that may stand at once

// The knights (the village watch, inverted).
const KNIGHT_HP = 60;
const KNIGHT_SPEED = 120;        // engage speed, units per second
const KNIGHT_RADIUS = 17;
const KNIGHT_DMG = 12;           // damage per swing (to a minion or the necromancer)
const KNIGHT_ATTACK_CD = 720;    // ms between a knight's swings
const KNIGHT_ATTACK_REACH = 18;  // a knight within this (+radii) of a threat can swing
const KNIGHT_SEP = 30;           // knights push apart, so they form a line not a stack
const KNIGHT_PER_POST = 3;       // how many knights each post musters (the host gate)
const AGGRO_RADIUS = 360;        // a threat within this of a guard rouses it to engage
const KNIGHT_WANDER_SPEED = 40;  // idle drift, units/s
const KNIGHT_WANDER_RETARGET_MS = 1500; // re-roll a wander heading this often
const KNIGHT_LEASH = 250;        // a guard steers home if it drifts past this
const CLEANUP_AGGRO_FRAC = 0.2;  // once this few remain, all rouse so a march always ends
const CAPTAIN_HP_MUL = 2.4;      // a captain's hp over a common knight
const CAPTAIN_DMG = 17;          // damage a captain's swing deals (vs KNIGHT_DMG)

// Priests — the chantry's casters. A priest never melees; once roused it channels
// holy mana and, when full, LOCKS the nearest skeleton in range and a holy beam
// builds (the windup) before the kill lands — a telegraph the player can read and
// answer. Two counters break the rite, so the threat is interactive rather than an
// unavoidable tax on the horde: (1) crowd the priest with skeletons and its
// concentration falters, slowing the channel — making the old "mass the dead and
// rush it" counter mechanically true; (2) interpose the necromancer's body on the
// building beam and the smite fails, sparing the skeleton at no cost to your own
// life (a priest still never bites you). Killable like any knight (counts toward
// the host), and frailer than a captain.
const PRIEST_HP_MUL = 1.4;          // a priest's hp over a common knight (a soft backline)
const PRIEST_CHARGE_MS = 3400;      // time to charge one smite while unswarmed (the channel)
const PRIEST_SMITE_RANGE = 230;     // a charged priest locks the nearest skeleton within this
const PRIEST_SMITE_WINDUP_MS = 900; // after locking, the beam builds this long before the kill — the reaction window
const PRIEST_SWARM_RADIUS = 92;     // skeletons crowding this close break the priest's concentration
const PRIEST_SWARM_SLOW = 0.55;     // each crowding skeleton adds this to the charge-time multiplier (N near -> channels in CHARGE_MS*(1+N*this))
const PRIEST_BLOCK_HALF = 16;       // the necromancer interposed within this (+radii) of the beam interrupts the rite
const PRIEST_SMITE_MS = 460;        // how long the holy-flash FX lingers

// Crossbowmen — the watch's ranged arm (mirror of the Vigil's spitter). A
// crossbowman never melees: it holds a standoff and looses a dodgeable bolt at the
// nearest threat (the necromancer or a skeleton). It punishes the core loop —
// standing still to inscribe the raising-pentagram — so the counters are to break
// line of sight behind a barricade (a bolt is stopped by one), bodyblock with the
// horde, or simply keep moving. Frail (a soft target to rush down) and killable
// like any knight (counts toward the host).
const CROSSBOW_HP_MUL = 1.0;        // a crossbowman's hp over a common knight (frail backline)
const CROSSBOW_RANGE = 320;         // it looses at a threat within this
const CROSSBOW_STANDOFF = 190;      // it backs away from a threat closer than this (kiting)
const CROSSBOW_SHOOT_CD = 1500;     // ms between bolts
const BOLT_SPEED = 360;             // a bolt's flight speed, units/s
const BOLT_DMG = 10;                // damage a bolt deals (hero or skeleton)
const BOLT_TTL_MS = 2600;           // a bolt fades after this long aloft (a range cap)

// Standard-bearers — the watch's support (the defenders' answer to the Vigil's
// mender). A standard-bearer carries no special attack; it melees like a common
// knight, but its raised banner emits a RALLY aura: every other knight within it
// swings faster, bites harder, and slowly mends. The read is "kill the support
// first" — fell the bearer and the buff collapses. Stouter than a common knight
// (it leads from the line), killable, and counts toward the host.
const BANNER_HP_MUL = 1.6;          // a standard-bearer's hp over a common knight
const BANNER_RADIUS = 150;          // the rally aura reaches this far
const BANNER_HASTE = 0.75;          // a rallied knight's swing cooldown is scaled by this (25% faster)
const BANNER_DMG_MUL = 1.25;        // a rallied knight's swing deals this much of its damage
const BANNER_HEAL = 4;              // hp/sec a rallied knight mends, up to its maxHp (a slow attrition edge)

// Menders — the chantry's field-chaplains (a direct port of the Vigil's healer).
// A mender never melees: it holds a standoff and channels a STRONG single-target
// heal into the most-wounded knight in range, undoing the horde's chip damage.
// Distinct from a standard-bearer (a small passive aura that melees): the mender is
// a backline that does nothing but mend — so kill it first. Frail.
const MENDER_HP_MUL = 1.2;          // a mender's hp over a common knight (a soft backline)
const MENDER_RANGE = 240;           // it mends the most-wounded knight within this
const MENDER_STANDOFF = 170;        // it kites away from a threat closer than this
const MENDER_HEAL = 16;             // hp/sec it channels into its mark (strong, single-target)

// Paladins — the watch's wall. A paladin melees like a common knight, but its plate
// shaves a FLAT amount off every blow it takes (to a floor, so it still dies): chip
// damage barely scratches it, forcing the horde to focus-fire or overwhelm. Distinct
// from a captain (just a bigger hp pool). Armour is applied in hurtKnight.
const PALADIN_HP_MUL = 1.8;         // a paladin's hp over a common knight
const PALADIN_ARMOR = 6;            // flat damage shaved off each blow a paladin takes
const PALADIN_MIN_DMG = 1;          // ...but every blow still lands at least this (it is mortal)

// Marshals — the watch's cavalry. A marshal melees between charges, but periodically
// locks a heading and DASHES in a straight line at high speed; the impact deals heavy
// damage and a long knockback to whatever it strikes (necromancer or skeleton), then
// it recovers. Fast, high-pressure, and punishes a clumped horde — keep moving and
// don't bunch up. Distinct from every other knight (a new movement mechanic).
const MARSHAL_HP_MUL = 1.5;         // a marshal's hp over a common knight
const MARSHAL_CHARGE_CD = 2600;     // ms between charges
const MARSHAL_CHARGE_MS = 420;      // how long a charge dash lasts
const MARSHAL_CHARGE_SPEED = 520;   // dash speed, units/s (far above KNIGHT_SPEED)
const MARSHAL_CHARGE_RANGE = 340;   // it begins a charge at a target within this (and off cooldown)
const MARSHAL_IMPACT_DMG = 20;      // damage a charge impact deals
const MARSHAL_KNOCKBACK = 120;      // how far an impact flings what it strikes

// Obstacles — the village's solid structures (wells, altars) block bodies; the
// hero, minions and knights weave around them. Houses and graves are passable
// (you raze the former, raise at the latter). Radii are roughly the footprint.
const OBSTACLE_KINDS = new Set<NodeKind>(["well", "altar"]);
const OBSTACLE_RADIUS: Partial<Record<NodeKind, number>> = { well: 22, altar: 24 };

// Barricades — walls strung between neighbouring posts. They block movement (a
// capsule: the segment plus this half-thickness) for every body, but NOT the
// totem/altar bursts. The necromancer weaves them as cover.
const BARRICADE_HALF = 8;        // half-thickness of a barricade wall (collision)
const BARRICADE_VIS_THICK = 26;  // drawn thickness of the barricade sprite

// Causeways — open lanes the necromancer runs swift along (cleared roads).
const CAUSEWAY_HALF = 30;        // half-width of a causeway lane
const CAUSEWAY_BOOST = 1.4;      // hero speed multiplier while on a causeway

// Houses — razing one desecrates it, HEALING the horde (inversion of the parent's
// lit-dwelling mend). Held long enough a razed house RISES into a bone-totem that
// pulses the watch; a knight can re-bless (reconsecrate) a razed one, scarring the
// ground so it can't be razed again for a while. All live-play, never persisted.
const DESEC_REACH = 22;          // a minion within this (+radii) of a house razes it
const DESEC_HEAL = 8;            // HP mended, distributed across the horde, per raze
const HEAL_CAP = 0.7;            // …but the village can only rally the horde to this frac of maxHp
const HOUSE_RISE_MS = 5200;      // a razed house held this long rises into a totem…
const TOTEM_RADIUS = 96;         // …and then pulses knights within this each frame
const TOTEM_DMG = 9;             // …for this much per second (autonomous, no charge gate)
const RECONSECRATE_REACH = 26;   // a knight within this (+radii) of a razed house re-blesses it
const RECONSECRATE_MS = 6000;    // a re-blessed house scars the ground this long (barring re-razing)
const SCAR_RADIUS = 60;          // the scar's drawn reach (it bars re-razing, not the horde's path)

// Altar — a blood/bone altar, body-blocking, holds a one-shot burst. Stand by it
// and it fires: a wide burst that fells/wounds every knight and razes every house
// in reach, then the altar is spent.
const ALTAR_TRIGGER_REACH = 46;  // necromancer centre within this (+altar radius) fires it
const ALTAR_BURST_R = 200;       // the burst's reach
const ALTAR_BURST_DMG = 60;      // damage dealt to every knight caught

// Scoring — overrunning a village banks a score. Tuned for relationships, not
// magnitudes: faster pays, a razed/unscathed village pays, and a harder village
// multiplies it all. (Score feeds relics — the currency for both rites and perks.)
const SCORE_PER_KNIGHT = 100;        // base, per knight in the host
const SCORE_TARGET_PER_KNIGHT = 1700; // ms per knight you're "expected" to take
const SCORE_SPEED_PER_SEC = 20;      // points per second cleared under that target
const SCORE_HOUSES_MAX = 300;        // full points for a fully-razed village
const SCORE_SURVIVAL_MAX = 200;      // full points for full HP at the overrun
const SCORE_UNTOUCHED = 250;         // flawless bonus (no blow landed all march)

const HIT_FLASH_MS = 150;        // how long a body flashes from a fresh blow

// Relics — the cross-march unlock currency (the inversion of the Vigil's embers).
// An overrun banks a share of its score; even a broken march leaves the relics of
// the knights you felled, so progress never fully stalls. Spent in the picker to
// learn new raising-rites.
const RELIC_SCORE_DIV = 12;      // relics from an overrun = score ÷ this (min 1)
const RELIC_PER_KILL = 1;        // relics a fall still leaves, per knight felled

const NECRO_LEGACY_KEY = "necromancer.legacy.v1";

// ---------- Villages (levels) ----------
// Hand-tuned villages, the same generation dials the parent's cities use, trimmed
// and renamed: how many places, how dense, how many wells/altars/graves (the raise
// sites), and how many patrol posts (each musters a wave of knights — the host
// gate). A march has no flame to spend and no dawn to reach.
interface LevelDef {
  id: string;
  name: string;
  epigraph: string;
  // The march's story. The villages are one campaign — the wronged dead-speaker
  // risen from unhallowed ground, marching village by village until nothing in
  // the low country can stand between the horde and the last bell. `story` is a
  // chapter that names where the march came from and where it rolls next; a
  // village is reachable only after overrunning the one before it (see
  // `villageUnlocked` — the villages unlock in LEVELS order). Shown in the
  // picker (with the PROLOGUE in front of the very first march).
  story: string;
  art?: string;        // optional establishing image (art/village-*.jpg); silent-fail
  nodeCount: number;
  minDist: number;
  houseFrac: number;   // fraction of placed nodes that stay plain ground (not a house)
  wellCount: number;
  altarCount: number;
  graveCount: number;  // open graves — the raise sites
  postCount: number;   // patrol posts — each musters KNIGHT_PER_POST knights
  postSpacing: number;
  barricadeCount: number; // walls woven between neighbouring posts (cover)
  causewayCount: number;  // open lanes the necromancer runs swift along
  captainCount?: number;  // posts whose lead knight is a stout captain (default 0)
  priestCount?: number;   // posts that muster a mana-channeling priest (default 0)
  crossbowCount?: number; // posts whose third knight is a ranged crossbowman (default 0)
  bannerCount?: number;   // posts that muster an extra rally-aura standard-bearer (default 0)
  menderCount?: number;   // posts that muster an extra backline mender/chaplain (default 0)
  paladinCount?: number;  // posts that muster an extra armoured paladin wall (default 0)
  marshalCount?: number;  // posts that muster an extra charging marshal/cavalry (default 0)
  sizeScale?: number;     // arena size = W/H × this (default 1); leans the difficulty
}

const LEVELS: LevelDef[] = [
  {
    id: "hollowmere",
    name: "Hollowmere",
    epigraph: "A drowsy lakeside hamlet, its watch thin and its dead shallow-buried. A fair first march.",
    story: "It begins where they buried you: the drowsy hamlet by the lake, its dead " +
      "laid shallow and its watch half-asleep at the posts. The folk here still speak " +
      "your name in whispers — let their knights learn to speak it too. Master the shape " +
      "of the march — the raising, the razing, the feeding of the horde — for the church " +
      "has long ears, and word rows faster than a corpse can walk.",
    art: "art/village-hollowmere.jpg",
    nodeCount: 112, minDist: 72,
    houseFrac: 0.18, wellCount: 4, altarCount: 2, graveCount: 6,
    postCount: 5, postSpacing: 360,
    barricadeCount: 7, causewayCount: 6, sizeScale: 0.9,
  },
  {
    id: "tithe-barrows",
    name: "The Tithe Barrows",
    epigraph: "Burial mounds heaped over generations. Graves are many here — but so are the knights who keep them.",
    story: "The survivors of Hollowmere fled to the barrows and knelt among their " +
      "ancestors, and the church answered: captains at the mounds, a priest with his " +
      "smiting fire, crossbows on the heights. But generations of the dutiful dead lie " +
      "tithed here, grave upon grave — every one of them yours to call. Take the priest " +
      "first; he burns what you raise.",
    art: "art/village-barrows.jpg",
    nodeCount: 124, minDist: 66,
    houseFrac: 0.22, wellCount: 3, altarCount: 4, graveCount: 9,
    postCount: 7, postSpacing: 320,
    barricadeCount: 6, causewayCount: 9, captainCount: 2, priestCount: 1,
    crossbowCount: 2, menderCount: 1, sizeScale: 1.0,
  },
  {
    id: "saint-aubers",
    name: "Saint Auber's Rest",
    epigraph: "A walled chantry-town where the faithful sleep. The watch is thick and the barricades many.",
    story: "The chantry-town has walled itself against you, and the bell over Saint " +
      "Auber's bones tolls your coming each dusk. The church has emptied its garrisons " +
      "behind those barricades — captains, paladins, banners, and priests enough to " +
      "scorch a legion. Few graves lie within the wall, so husband every soul; when the " +
      "bell falls silent, the faithful will learn what their saint sleeps through.",
    art: "art/village-aubers.jpg",
    nodeCount: 118, minDist: 70,
    houseFrac: 0.16, wellCount: 5, altarCount: 3, graveCount: 5,
    postCount: 9, postSpacing: 270,
    barricadeCount: 12, causewayCount: 4, captainCount: 4, priestCount: 3,
    crossbowCount: 4, bannerCount: 2, menderCount: 2, paladinCount: 2, sizeScale: 1.1,
  },
  {
    id: "gallows-fen",
    name: "Gallows Fen",
    epigraph: "Marsh and gibbet, far from any lord's help. Few houses, but the dead lie thick and willing.",
    story: "What was left of three villages waded into the fen, where the lords' law " +
      "ends and only the gibbet keeps order. The marshals' horses churn the causeways " +
      "and no help is coming — for them or from them. But the hanged lie thick in that " +
      "black water, and every one went down with a grievance. Raise them all, and the " +
      "low country is yours.",
    art: "art/village-fen.jpg",
    nodeCount: 104, minDist: 84,
    houseFrac: 0.30, wellCount: 2, altarCount: 5, graveCount: 8,
    postCount: 6, postSpacing: 400,
    barricadeCount: 10, causewayCount: 3, captainCount: 2, priestCount: 2,
    crossbowCount: 3, bannerCount: 1, paladinCount: 1, marshalCount: 2, sizeScale: 1.15,
  },
];

function levelById(id: string): LevelDef | undefined {
  return LEVELS.find((l) => l.id === id);
}

// ---------- The campaign (the marches as one war) ----------
// The villages are a single arc, told in order: the wronged dead-speaker risen
// from unhallowed ground, marching from village to village until nothing in the
// low country is left to stand against the horde. The PROLOGUE frames the first
// march; each LevelDef.story is a chapter linking the village before to the
// village after; the EPILOGUE plays once every village is overrun. The villages
// unlock in LEVELS order (`villageUnlocked`), so the campaign is the
// progression — you cannot reach the Tithe Barrows until Hollowmere is yours.
const PROLOGUE =
  "They buried you in unhallowed ground for the crime of asking the dead a " +
  "question, and the village slept sounder for it. But the grave taught you the " +
  "answer, and the answer walked you back out. The church has closed the low " +
  "country against you now: every post mustered, every steeple watching. Very " +
  "well. If they will not let you rest, you will show them, village by village, " +
  "how many of their dead agree with you.";
const EPILOGUE =
  "Four villages, four hosts, and no bell left ringing between the lake and the " +
  "fen. The watch that put you in the ground is undone to the last knight, and " +
  "the low country lies quiet under a sky no prayer troubles. The dead walk " +
  "beside you now, patient and past counting — and at last, so are you. The " +
  "grave, for once, keeps faith.";

// Sequential progression: the first village is always open; each later one
// unlocks only once the village before it in LEVELS has been overrun at least
// once (a `best` time is recorded on every overrun). This is what threads the
// marches into a campaign — you walk the road the way it is told. (A duel link
// bypasses this on purpose: answering a gauntlet is a guest pass into a village
// the march has not yet reached, exactly like the Vigil's.)
function villageUnlocked(level: LevelDef, l: NecroLegacy): boolean {
  const i = LEVELS.indexOf(level);
  if (i <= 0) return true;
  return !!l.best[LEVELS[i - 1].id];
}

// Roman-numeral chapter label for a village (its 1-based place in the campaign).
const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
function storyChapter(level: LevelDef): string {
  const i = LEVELS.indexOf(level);
  return ROMAN[i] ?? String(i + 1);
}

// ---------- Arena generation ----------
// The same Poisson-disc-ish placement + kind assignment as the parent, trimmed to
// return plain {x,y,kind} nodes (no edges/adjacency — a march never spreads light
// along streets). Most nodes are houses; a houseFrac slice stays plain ground;
// wellCount wells + altarCount altars are scattered; patrol posts are placed with
// spacing; then graves are placed clear of the posts and of each other.

function generateNecroVillage(
  level: LevelDef,
  w = W * (level.sizeScale ?? 1),
  h = H * (level.sizeScale ?? 1),
): { nodes: ArenaNode[]; posts: { x: number; y: number }[] } {
  const nodes: ArenaNode[] = [];
  let guard = 0;
  while (nodes.length < level.nodeCount && guard++ < 20000) {
    const x = 60 + rnd() * (w - 120);
    const y = 60 + rnd() * (h - 120);
    if (nodes.every((n) => (n.x - x) ** 2 + (n.y - y) ** 2 > level.minDist ** 2)) {
      nodes.push({ x, y, kind: "house" });
    }
  }

  const shuffled = shuffle([...nodes]);
  // A houseFrac slice stays plain ground — modelled as a passable "house" that
  // never desecrates is wrong; instead they become wells removed below? No: keep
  // it simple and faithful — the frac is just left as houses; wells/altars/graves
  // are carved out of the shuffled pool, the rest are houses (standing dwellings).
  const nGround = Math.floor(nodes.length * level.houseFrac);
  // Plain ground: mark a slice as wells-less filler by leaving them houses is not
  // ideal, so we drop them from the desecratable set by turning them into "well"
  // would block movement. Instead, plain ground is simply fewer houses — we carve
  // wells/altars first, then graves, then the rest remain houses. The houseFrac
  // governs how many are pulled aside as non-house scatter (wells stand in for it
  // only via wellCount). To honour houseFrac without inventing a kind, we leave a
  // nGround slice as houses too — they are the village's plain homes. (Kept simple.)
  void nGround;

  let cursor = 0;
  const take = (n: number): ArenaNode[] => {
    const slice = shuffled.slice(cursor, cursor + n);
    cursor += n;
    return slice;
  };
  take(level.wellCount).forEach((n) => (n.kind = "well"));
  take(level.altarCount).forEach((n) => (n.kind = "altar"));

  // Patrol posts — placed on still-house nodes, spaced apart so waves don't stack.
  const posts: { x: number; y: number }[] = [];
  for (const n of shuffled) {
    if (n.kind !== "house") continue;
    if (posts.every((p) => (p.x - n.x) ** 2 + (p.y - n.y) ** 2 > level.postSpacing ** 2)) {
      posts.push({ x: n.x, y: n.y });
      if (posts.length >= level.postCount) break;
    }
  }

  // Graves — placed on still-house nodes, clear of the posts and of each other so
  // a raise site is never atop a muster point.
  const graveSpacing = level.minDist * 1.4;
  const graves: ArenaNode[] = [];
  for (const n of shuffled) {
    if (n.kind !== "house") continue;
    if (posts.some((p) => (p.x - n.x) ** 2 + (p.y - n.y) ** 2 < (level.postSpacing * 0.5) ** 2)) continue;
    if (graves.every((g) => (g.x - n.x) ** 2 + (g.y - n.y) ** 2 > graveSpacing ** 2)) {
      n.kind = "grave";
      n.raisesLeft = GRAVE_RAISES;
      graves.push(n);
      if (graves.length >= level.graveCount) break;
    }
  }

  return { nodes, posts };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// Closest point on segment AB to P, and the distance to it. The workhorse for
// both barricade collision (capsule = segment + radius) and "is the hero on a
// causeway?" (distance to the lane's centre line).
function closestOnSegment(
  px: number, py: number, ax: number, ay: number, bx: number, by: number,
): { x: number; y: number; d: number } {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy || 1;
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1);
  const x = ax + dx * t, y = ay + dy * t;
  return { x, y, d: Math.hypot(px - x, py - y) };
}

// Do segments A(a→b) and B(c→d) cross? Standard orientation test — used to tell
// whether a barricade stands between a crossbowman and its mark (so it holds fire
// rather than loosing into a wall) and whether a bolt in flight has struck one.
function segsCross(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number,
): boolean {
  const o = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
  const o1 = o(ax, ay, bx, by, cx, cy), o2 = o(ax, ay, bx, by, dx, dy);
  const o3 = o(cx, cy, dx, dy, ax, ay), o4 = o(cx, cy, dx, dy, bx, by);
  return o1 !== o2 && o3 !== o4;
}

// Does any barricade stand on the line between two points? (Bolts and LOS both ask.)
function barricadeBetween(s: NecroState, ax: number, ay: number, bx: number, by: number): boolean {
  for (const f of s.barricades) {
    if (segsCross(ax, ay, bx, by, f.x1, f.y1, f.x2, f.y2)) return true;
  }
  return false;
}

// String `count` line segments between pairs of nodes whose gap falls in
// [lo, hi], hugging each anchor's nearest in-band neighbour so the segment runs
// along the village grid. Barricades want short gaps (walls between neighbours);
// causeways want longer gaps (lanes across a quarter). Graves are skipped so the
// raise sites stay clear. Pure geometry — it only reads the placed nodes.
function weaveSegments(
  nodes: ArenaNode[], count: number, lo: number, hi: number,
): Segment[] {
  const segs: Segment[] = [];
  const pool = nodes.filter((n) => n.kind !== "grave");
  if (pool.length < 2) return segs;
  let guard = 0;
  while (segs.length < count && guard++ < count * 40) {
    const a = pool[Math.floor(rnd() * pool.length)];
    let best: ArenaNode | null = null, bestD = Infinity;
    for (const b of pool) {
      if (b === a) continue;
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      if (d >= lo && d <= hi && d < bestD) { bestD = d; best = b; }
    }
    if (best) segs.push({ x1: a.x, y1: a.y, x2: best.x, y2: best.y });
  }
  return segs;
}

// Push a moving body (hero, minion or knight) out of any blocking terrain it has
// overlapped — solid scenery (circle-vs-circle) and barricades (circle-vs-segment)
// — then back inside the world bounds. Shove along the normal so a body slides
// along an edge rather than stopping dead.
function pushOut(s: NecroState, x: number, y: number, radius: number): { x: number; y: number } {
  for (const n of s.solids) {
    const rr = radius + (OBSTACLE_RADIUS[n.kind] || 0);
    let dx = x - n.x, dy = y - n.y;
    let d = Math.hypot(dx, dy);
    if (d >= rr) continue;
    if (d === 0) { dx = 1; dy = 0; d = 1; }
    x = n.x + (dx / d) * rr;
    y = n.y + (dy / d) * rr;
  }
  for (const f of s.barricades) {
    const rr = radius + BARRICADE_HALF;
    const c = closestOnSegment(x, y, f.x1, f.y1, f.x2, f.y2);
    if (c.d >= rr) continue;
    let dx = x - c.x, dy = y - c.y, d = c.d;
    if (d === 0) {
      const fx = f.x2 - f.x1, fy = f.y2 - f.y1, fl = Math.hypot(fx, fy) || 1;
      dx = -fy / fl; dy = fx / fl; d = 1;
    }
    x = c.x + (dx / d) * rr;
    y = c.y + (dy / d) * rr;
  }
  return { x: clamp(x, radius, s.w - radius), y: clamp(y, radius, s.h - radius) };
}

// Build a fresh march: dress the village, drop the necromancer at its heart, and
// muster a finite host of knights from each patrol post.
// ---------- Rival duels (zero-backend async challenges) ----------
// Any finished march folds into a compact URL-safe token: the arena seed (the
// same seed rebuilds the same village everywhere), the challenger's kill
// timeline, and how their run ended. Opening the game with ?duel=<token> stages
// the SAME battlefield with the rival's echo pacing you on the HUD; the end
// screen calls the verdict and offers the counter-challenge. No server — the
// link IS the duel. The codec/verdict are pure and mirrored verbatim across the
// five siblings (only GAME_TAG differs, so a token never opens the wrong game).
const GAME_TAG = "necro";
const NAME_KEY = "lightbringer.rival.name"; // one signature across all five games

interface DuelRun {
  name: string;    // the challenger's signature (sanitized on decode)
  level: string;   // level id — the same ground
  seed: number;    // arena seed — the same village, the same watch
  weapon: string;  // their equipped rite id (display only)
  result: "won" | "lost";
  ms: number;      // their clock when the run ended
  score: number;   // their final score (display only; the verdict never reads it)
  kills: number[]; // ms timestamp of each knight felled, ascending — the echo
}

// The deterministic PRNG behind a duel seed (same as the Vigil's seal roller).
function mulberry32(a: number): () => number {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Generation-path randomness goes through this hook so a duel seed rebuilds the
// identical arena. buildArena swaps in mulberry32(seed) for the build, then
// restores Math.random — live-sim rolls (drops, AI jitter) stay truly random.
let rnd: () => number = Math.random;

// Fisher–Yates over rnd() — the old sort(() => random - 0.5) shuffle leans on
// engine sort internals, which a cross-device duel seed can't afford.
function shuffle<T>(arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
  }
  return arr;
}

// A rival's name travels inside the token and lands in overlay HTML — strip
// anything markup-shaped and cap it. An empty signature gets the stock one.
function sanitizeName(raw: unknown): string {
  const s = String(raw ?? "").replace(/[<>&"'`]/g, "").replace(/\s+/g, " ").trim();
  return s.slice(0, 24) || "A rival";
}

// Kill times ride as delta-encoded deciseconds (small ints, so the JSON stays
// tight); the whole record is JSON → base64url. ~100 kills ≈ a 500-char token.
function encodeDuel(run: DuelRun): string {
  let prev = 0;
  const k = run.kills.map((t) => {
    const ds = Math.max(prev, Math.round(t / 100));
    const d = ds - prev; prev = ds; return d;
  });
  const json = JSON.stringify({
    v: 1, g: GAME_TAG, n: run.name, l: run.level, s: run.seed, w: run.weapon,
    r: run.result === "won" ? 1 : 0, t: Math.round(run.ms), sc: Math.round(run.score), k,
  });
  return btoa(unescape(encodeURIComponent(json)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Strict decode: any malformed, foreign-game, or unknown-level token yields
// null (a bad link must never throw mid-boot). Numbers are re-validated — the
// token is player-supplied data.
function decodeDuel(token: string): DuelRun | null {
  try {
    const b64 = token.replace(/-/g, "+").replace(/_/g, "/");
    const o = JSON.parse(decodeURIComponent(escape(atob(b64)))) as Record<string, unknown>;
    if (o.v !== 1 || o.g !== GAME_TAG) return null;
    if (!levelById(String(o.l))) return null;
    const seed = Number(o.s);
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) return null;
    if (!Array.isArray(o.k)) return null;
    let acc = 0;
    const kills: number[] = [];
    for (const d of o.k) {
      const n = Number(d);
      if (!Number.isFinite(n) || n < 0) return null;
      acc += Math.round(n);
      kills.push(acc * 100);
    }
    const ms = Number(o.t), score = Number(o.sc);
    if (!Number.isFinite(ms) || ms < 0 || !Number.isFinite(score)) return null;
    return {
      name: sanitizeName(o.n), level: String(o.l), seed: seed >>> 0,
      weapon: String(o.w ?? ""), result: o.r === 1 ? "won" : "lost",
      ms: Math.round(ms), score: Math.round(score), kills,
    };
  } catch { return null; }
}

// How many of the rival's kills had landed by `elapsed` — the echo's pace, read
// by the HUD every frame and by the tests. Kills are ascending, so break early.
function rivalKillsAt(rival: DuelRun, elapsed: number): number {
  let n = 0;
  for (const t of rival.kills) { if (t <= elapsed) n++; else break; }
  return n;
}

// Who takes the duel. Overrunning beats falling; two overruns race the clock;
// two falls compare how many knights each dragged down, then who lasted longer.
// Score is deliberately not consulted — it bends with rites and perks, while
// time-and-kills on the same seed is apples to apples.
function duelVerdict(mine: DuelRun, rival: DuelRun): "win" | "loss" | "draw" {
  if (mine.result !== rival.result) return mine.result === "won" ? "win" : "loss";
  if (mine.result === "won") {
    if (mine.ms !== rival.ms) return mine.ms < rival.ms ? "win" : "loss";
    return "draw";
  }
  if (mine.kills.length !== rival.kills.length) {
    return mine.kills.length > rival.kills.length ? "win" : "loss";
  }
  if (mine.ms !== rival.ms) return mine.ms > rival.ms ? "win" : "loss";
  return "draw";
}

function buildArena(level: LevelDef, seed?: number): NecroState {
  // The whole build runs on a seeded stream: pass a rival's seed and the same
  // village rises — same houses, same graves, same watch — on any device. Left
  // unseeded, a fresh roll is drawn (and kept on s.seed), so ANY march can be
  // turned into a challenge after the fact.
  const arenaSeed = (seed ?? Math.floor(Math.random() * 0x100000000)) >>> 0;
  rnd = mulberry32(arenaSeed);
  const w = Math.round(W * (level.sizeScale ?? 1));
  const h = Math.round(H * (level.sizeScale ?? 1));
  const { nodes: scenery, posts } = generateNecroVillage(level, w, h);
  const barricades = weaveSegments(scenery, level.barricadeCount, level.minDist * 0.9, level.minDist * 2.0);
  const causeways = weaveSegments(scenery, level.causewayCount, level.minDist * 3, level.minDist * 5);
  const hero: Hero = {
    x: w / 2, y: h / 2, vx: 0, vy: 0, hp: HERO_HP, maxHp: HERO_HP, hurt: 0,
    charge: 0, overcharge: 0, frenzyUntil: 0, angle: 0,
  };
  const knights: Knight[] = [];
  const captainCount = Math.min(level.captainCount ?? 0, posts.length);
  const priestCount = Math.min(level.priestCount ?? 0, posts.length);
  const crossbowCount = Math.min(level.crossbowCount ?? 0, posts.length);
  const bannerCount = Math.min(level.bannerCount ?? 0, posts.length);
  const menderCount = Math.min(level.menderCount ?? 0, posts.length);
  const paladinCount = Math.min(level.paladinCount ?? 0, posts.length);
  const marshalCount = Math.min(level.marshalCount ?? 0, posts.length);
  // Muster one knight near a post — a small helper so the post's fixed three and
  // its (optional) extra defenders all spawn the same way.
  const muster = (post: { x: number; y: number }, k: Partial<Knight> & { hp: number }): void => {
    const a = rnd() * Math.PI * 2;
    const r = 18 + rnd() * 44;
    const x = clamp(post.x + Math.cos(a) * r, KNIGHT_RADIUS, w - KNIGHT_RADIUS);
    const y = clamp(post.y + Math.sin(a) * r, KNIGHT_RADIUS, h - KNIGHT_RADIUS);
    knights.push({
      x, y, vx: 0, vy: 0, hp: k.hp, maxHp: k.hp, dead: false,
      state: "guard",
      wanderAngle: rnd() * Math.PI * 2,
      wanderTimer: rnd() * KNIGHT_WANDER_RETARGET_MS,
      homeX: post.x, homeY: post.y,
      attackCd: 0, hit: 0, mana: 0, shootCd: 0, chargeCd: 0, chargeMs: 0,
      captain: k.captain, priest: k.priest, crossbow: k.crossbow, banner: k.banner,
      mender: k.mender, paladin: k.paladin, marshal: k.marshal,
    });
  };
  posts.forEach((post, pi) => {
    for (let j = 0; j < KNIGHT_PER_POST; j++) {
      const captain = j === 0 && pi < captainCount;
      // The 2nd of a post's knights is a priest on the first `priestCount` posts —
      // a backline caster standing apart from the post's lead (captain or not).
      const priest = j === 1 && pi < priestCount;
      // The 3rd is a ranged crossbowman on the first `crossbowCount` posts (it only
      // ever takes a common slot, so it never contends with the captain or priest).
      const crossbow = j === 2 && pi < crossbowCount;
      const hp = captain ? KNIGHT_HP * CAPTAIN_HP_MUL
        : priest ? KNIGHT_HP * PRIEST_HP_MUL
        : crossbow ? KNIGHT_HP * CROSSBOW_HP_MUL
        : KNIGHT_HP;
      muster(post, { hp, captain, priest, crossbow });
    }
    // The support/specialist defenders are EXTRA bodies the first N posts raise —
    // added, not slotted, so the post's fixed three are untouched.
    if (pi < bannerCount) muster(post, { hp: KNIGHT_HP * BANNER_HP_MUL, banner: true });
    if (pi < menderCount) muster(post, { hp: KNIGHT_HP * MENDER_HP_MUL, mender: true });
    if (pi < paladinCount) muster(post, { hp: KNIGHT_HP * PALADIN_HP_MUL, paladin: true });
    if (pi < marshalCount) muster(post, { hp: KNIGHT_HP * MARSHAL_HP_MUL, marshal: true });
  });
  // The equipped raising-rite and perk are re-derived from the legacy on every build
  // (the picker has the only chooser; a march is locked once it begins).
  const legacy = loadNecroLegacy();
  const rite = raiseTypeById(legacy.equipped);
  const perk = perkById(legacy.perkEquipped);
  const mods = perkMods(perk);
  const state: NecroState = {
    level, w, h, scenery,
    solids: scenery.filter((n) => OBSTACLE_KINDS.has(n.kind)),
    graves: scenery.filter((n) => n.kind === "grave"),
    barricades, causeways,
    hero, rite, perk, perkMods: mods, souls: SOUL_START + mods.soulStart, soulRegen: 0,
    minions: [], knights,
    wisps: [], motes: [], miasmas: [], raises: [], smites: [], bolts: [],
    fervor: 0, fervorUntil: 0,
    tollNext: TOLL_FIRST_MS, tolls: 0, tollFlash: 0,
    elapsed: 0, kills: 0, hits: 0, total: knights.length,
    housesTotal: scenery.filter((n) => n.kind === "house").length,
    desecCount: 0, reconsecrated: 0, raisedTotal: 0,
    seed: arenaSeed, killTimes: [],
    phase: "march",
  };
  rnd = Math.random; // the seeded window covers the build only — live sim rolls free
  return state;
}

const freshNecro = buildArena; // alias, mirrors app.ts freshGame naming

// ---------- March simulation (pure, headless-testable) ----------

function aliveKnights(s: NecroState): number {
  let n = 0;
  for (const e of s.knights) if (!e.dead) n++;
  return n;
}

function aliveMinions(s: NecroState): number {
  let n = 0;
  for (const m of s.minions) if (!m.dead) n++;
  return n;
}

function clearedPct(s: NecroState): number {
  return s.total ? s.kills / s.total : 1;
}

// The house readout for the HUD: how many houses are razed now, of the village's
// total, with a banner mark for any that have risen into bone-totems.
function houseReadout(s: NecroState): string {
  const risen = s.scenery.reduce((c, n) => c + (n.risen ? 1 : 0), 0);
  const base = `razed ${s.desecCount} / ${s.housesTotal}`;
  return risen ? `${base} · ${risen}⚑` : base;
}

// How much a village multiplies an overrun's score. Leans on the difficulty the
// data already encodes — the host size (postCount) and the ground to cover
// (sizeScale) — normalized so Hollowmere sits near 1.0 and the hardest near 1.5.
function difficultyMult(level: LevelDef): number {
  const pm = level.postCount / 5;     // 1.0 at hollowmere, ~1.8 at saint-aubers
  const sm = level.sizeScale ?? 1;
  return +(0.6 + 0.4 * pm * sm).toFixed(2);
}

interface ScoreBreakdown {
  base: number; speed: number; houses: number; survival: number;
  untouched: number; mult: number; total: number;
}

// Score a finished march. Pure — reads only the state, so the harness can drive
// it. Faster pays, a razed and unscathed village pays, and a harder village
// multiplies the lot.
function scoreRun(s: NecroState): ScoreBreakdown {
  const base = s.total * SCORE_PER_KNIGHT;
  const targetMs = s.total * SCORE_TARGET_PER_KNIGHT;
  const speed = Math.max(0, Math.round(((targetMs - s.elapsed) / 1000) * SCORE_SPEED_PER_SEC));
  const houses = s.housesTotal
    ? Math.round((s.desecCount / s.housesTotal) * SCORE_HOUSES_MAX) : 0;
  const survival = Math.round((s.hero.hp / s.hero.maxHp) * SCORE_SURVIVAL_MAX);
  const untouched = s.hits === 0 ? SCORE_UNTOUCHED : 0;
  const mult = difficultyMult(s.level);
  const total = Math.round((base + speed + houses + survival + untouched) * mult);
  return { base, speed, houses, survival, untouched, mult, total };
}

// Fell a knight: mark it dead, count the kill, grant souls directly, and — by
// chance — leave a gatherable soul-wisp (souls) and/or a rarer death-mote (a horde
// frenzy on pickup) where it fell. The single kill path, so every damage source
// (minion swing, totem pulse, altar burst) feeds souls and drops the same way.
function killKnight(s: NecroState, e: Knight): void {
  if (e.dead) return;
  e.dead = true;
  s.kills++;
  s.killTimes.push(Math.round(s.elapsed)); // the echo a duel token carries
  // Every felled knight spreads terror and re-opens the streak's window.
  s.fervor = Math.min(1, s.fervor + FERVOR_PER_KILL);
  s.fervorUntil = s.elapsed + FERVOR_WINDOW_MS;
  s.souls += SOUL_PER_KILL;
  if (Math.random() < WISP_DROP_CHANCE) {
    s.wisps.push({ x: e.x, y: e.y, until: s.elapsed + WISP_TTL_MS });
  }
  if (Math.random() < MOTE_DROP_CHANCE) {
    s.motes.push({ x: e.x, y: e.y, until: s.elapsed + MOTE_TTL_MS });
  }
}

// Lay a minion to rest: mark it dead and fire its rite's on-death power. A Plague
// skeleton bursts into a death-miasma where it fell. The single minion-death path,
// so every source (knight swing, bolt, smite, charge impact) triggers it the same.
function killMinion(s: NecroState, m: Minion): void {
  if (m.dead) return;
  m.dead = true;
  if (raiseTypeById(m.variant).power === "plague") {
    s.miasmas.push({ x: m.x, y: m.y, r: PLAGUE_CLOUD_R, until: s.elapsed + PLAGUE_CLOUD_MS });
  }
}

// Wound a knight from any source (minion swing, totem pulse, altar burst). The
// single damage path: a paladin's plate shaves a flat amount off each blow (to a
// floor, so it is still mortal), every other knight takes the blow whole. Flashes
// it and fells it (killKnight) at zero. Keeps paladin armour true everywhere.
function hurtKnight(s: NecroState, e: Knight, dmg: number): void {
  if (e.dead) return;
  const d = e.paladin ? Math.max(PALADIN_MIN_DMG, dmg - PALADIN_ARMOR) : dmg;
  e.hp -= d;
  e.hit = s.elapsed + HIT_FLASH_MS;
  if (e.hp <= 0) killKnight(s, e);
}

// Raise the dead: only while the raising-pentagram is inscribed (charge ≥ PENTA_RAISE_AT,
// i.e. the necromancer has held still — see stepMarch). Then for each grave he stands
// beside, off cooldown, with raises left and souls to spend and room in the horde,
// deduct souls, decrement
// the grave's raises (→ graveSpent), spawn RAISE_MIN..MAX minions in a burst, and
// push a bone-burst FX. The single raise path. A grave's cooldown rides on its own
// `desecAt`-style field — we reuse `desecAt` as the grave's last-raise time.
function stepRaise(s: NecroState): void {
  const h = s.hero;
  if (h.charge < PENTA_RAISE_AT) return; // the dead rise only beneath an inscribed sigil
  for (const g of s.graves) {
    if (g.graveSpent || !g.raisesLeft || g.raisesLeft <= 0) continue;
    const rr = (GRAVE_REACH + GRAVE_RADIUS) ** 2;
    if ((g.x - h.x) ** 2 + (g.y - h.y) ** 2 > rr) continue;
    // Cooldown: a grave's last-raise time is stored on desecAt (graves never
    // desecrate, so the field is free to reuse — keeps the node shape compact).
    const last = g.desecAt ?? -Infinity;
    if (s.elapsed - last < GRAVE_COOLDOWN_MS) continue;
    // The equipped rite shapes the raise: its skeleton kind costs more or fewer
    // souls, comes up in larger or smaller numbers, and stands with leaned hp.
    const rite = s.rite;
    const cost = Math.max(1, Math.round(RAISE_COST * rite.soulMul));
    if (s.souls < cost) continue;
    if (aliveMinions(s) >= MINION_CAP) continue;
    s.souls -= cost;
    g.raisesLeft -= 1;
    g.desecAt = s.elapsed;
    if (g.raisesLeft <= 0) g.graveSpent = true;
    const hp = Math.round(MINION_HP * rite.hpMul);
    // The Bone Colossus rite raises a single towering minion; every other rite raises
    // a burst of RAISE_MIN..MAX (+countBonus).
    const n = rite.power === "colossus"
      ? 1
      : RAISE_MIN + rite.countBonus + Math.floor(Math.random() * (RAISE_MAX - RAISE_MIN + 1));
    for (let i = 0; i < n; i++) {
      if (aliveMinions(s) >= MINION_CAP) break;
      const a = Math.random() * Math.PI * 2;
      const r = MINION_RADIUS + Math.random() * 22;
      const mx = clamp(g.x + Math.cos(a) * r, MINION_RADIUS, s.w - MINION_RADIUS);
      const my = clamp(g.y + Math.sin(a) * r, MINION_RADIUS, s.h - MINION_RADIUS);
      s.minions.push({
        x: mx, y: my, vx: 0, vy: 0,
        hp, maxHp: hp, dead: false,
        state: "follow", targetIdx: -1, attackCd: 0, hit: 0, bornAt: s.elapsed,
        variant: rite.id,
      });
      s.raisedTotal++;
    }
    // An overcharged sigil (the held stand past full, see stepMarch) empowers this
    // pulse: spend extra souls to raise one CHAMPION of the rite's kind, then the
    // overcharge is spent. Skipped silently if souls or horde room fall short — the
    // ordinary raise still stood.
    if (h.overcharge >= 1 && s.souls >= OVERCHARGE_EXTRA_COST && aliveMinions(s) < MINION_CAP) {
      s.souls -= OVERCHARGE_EXTRA_COST;
      h.overcharge = 0;
      const chp = Math.round(hp * CHAMPION_HP_MUL);
      const a = Math.random() * Math.PI * 2;
      const r = MINION_RADIUS + Math.random() * 22;
      s.minions.push({
        x: clamp(g.x + Math.cos(a) * r, MINION_RADIUS, s.w - MINION_RADIUS),
        y: clamp(g.y + Math.sin(a) * r, MINION_RADIUS, s.h - MINION_RADIUS),
        vx: 0, vy: 0, hp: chp, maxHp: chp, dead: false,
        state: "follow", targetIdx: -1, attackCd: 0, hit: 0, bornAt: s.elapsed,
        variant: rite.id, champion: true,
      });
      s.raisedTotal++;
      s.raises.push({ x: g.x, y: g.y, r: 64, until: s.elapsed + 480 }); // a bigger burst
    }
    s.raises.push({ x: g.x, y: g.y, r: 40, until: s.elapsed + 360 });
  }
}

// The nearest live knight to a point within `range` (or globally if `range` is
// Infinity, for the cleanup sweep), as an index into s.knights — or -1.
function nearestKnight(s: NecroState, x: number, y: number, range: number): number {
  let best = -1, bd = range * range;
  for (let i = 0; i < s.knights.length; i++) {
    const e = s.knights[i];
    if (e.dead) continue;
    const d = (e.x - x) ** 2 + (e.y - y) ** 2;
    if (d <= bd) { bd = d; best = i; }
  }
  return best;
}

// The minions: each picks the nearest live knight in MINION_AGGRO as its quarry
// (or globally once only a handful of knights remain, so a march always ends). With
// a quarry → attack: steer toward it with separation, swing MINION_DMG on cooldown
// (killKnight at ≤0). With none → follow: trail the necromancer, stopping at
// MINION_FOLLOW_DIST so the horde clusters at his heel. pushOut after the move.
function stepMinions(s: NecroState, dt: number): void {
  const h = s.hero;
  const cleanup = aliveKnights(s) > 0 && aliveKnights(s) <= Math.ceil(s.total * CLEANUP_AGGRO_FRAC);
  // While the horde is frenzied (a gathered death-mote), every minion swings faster
  // and bites harder for the window; Swift Dead (a perk) hastens the horde's travel.
  const frenzied = s.elapsed < h.frenzyUntil;
  for (const m of s.minions) {
    if (m.dead) continue;
    m.attackCd = Math.max(0, m.attackCd - dt);
    // The skeleton's kind (its raising-rite) leans its pace and bite; a champion
    // (overcharged raise) hits harder still.
    const def = raiseTypeById(m.variant);
    const moveSpeed = MINION_SPEED * def.speedMul * s.perkMods.minionSpeedMul;

    // Pick a quarry: the nearest knight in aggro range (global during cleanup).
    const ti = nearestKnight(s, m.x, m.y, cleanup ? Infinity : MINION_AGGRO);
    m.targetIdx = ti;

    let dx: number, dy: number, speed: number;
    if (ti >= 0) {
      m.state = "attack";
      const target = s.knights[ti];
      dx = target.x - m.x; dy = target.y - m.y;
      const dist = Math.hypot(dx, dy) || 1;
      // Swing if in reach, off cooldown.
      const reach = MINION_RADIUS + KNIGHT_RADIUS + MINION_ATTACK_REACH;
      if (dist <= reach && m.attackCd <= 0) {
        let dmg = MINION_DMG * def.dmgMul;
        if (m.champion) dmg *= CHAMPION_DMG_MUL;
        if (frenzied) dmg *= FRENZY_DMG_MUL;
        dmg *= 1 + FERVOR_DMG * s.fervor; // spreading terror emboldens the horde
        hurtKnight(s, target, dmg);
        m.attackCd = MINION_ATTACK_CD * (frenzied ? FRENZY_HASTE : 1);
      }
      dx /= dist; dy /= dist;
      // Separation among fellow minions so the horde packs rather than overlaps.
      for (const o of s.minions) {
        if (o === m || o.dead) continue;
        const ox = m.x - o.x, oy = m.y - o.y, od = Math.hypot(ox, oy);
        if (od > 0 && od < MINION_SEP) { dx += (ox / od) * 0.7; dy += (oy / od) * 0.7; }
      }
      const mm = Math.hypot(dx, dy) || 1; dx /= mm; dy /= mm;
      speed = moveSpeed;
    } else {
      m.state = "follow";
      dx = h.x - m.x; dy = h.y - m.y;
      const dist = Math.hypot(dx, dy) || 1;
      // Separation so followers fan out around the necromancer.
      for (const o of s.minions) {
        if (o === m || o.dead) continue;
        const ox = m.x - o.x, oy = m.y - o.y, od = Math.hypot(ox, oy);
        if (od > 0 && od < MINION_SEP) { dx += (ox / od) * 0.6 * dist; dy += (oy / od) * 0.6 * dist; }
      }
      const mm = Math.hypot(dx, dy) || 1;
      dx /= mm; dy /= mm;
      speed = dist > MINION_FOLLOW_DIST ? moveSpeed : 0; // hold at the heel
    }
    m.vx = dx * speed; m.vy = dy * speed;
    const p = pushOut(s, m.x + (m.vx * dt) / 1000, m.y + (m.vy * dt) / 1000, MINION_RADIUS);
    m.x = p.x; m.y = p.y;
  }
}

// The nearest live minion to a point, as an index into s.minions — or -1.
function nearestMinion(s: NecroState, x: number, y: number, range: number): number {
  let best = -1, bd = range * range;
  for (let i = 0; i < s.minions.length; i++) {
    const m = s.minions[i];
    if (m.dead) continue;
    const d = (m.x - x) ** 2 + (m.y - y) ** 2;
    if (d <= bd) { bd = d; best = i; }
  }
  return best;
}

// The knights (the inverted stepShades): each guards its post (wandering on a
// leash) until the necromancer OR any minion comes within AGGRO_RADIUS, then
// engages and never settles. Engaging, it targets the nearest THREAT — the
// necromancer or a minion, whichever is closer — closes, and swings on a cooldown:
// a minion takes a blow (and may die); the necromancer loses HP gated by i-frames
// (hits++, knockback). Once only a handful remain, the rest rouse so a march ends.
// The Muster — the march's pacing engine (the Vigil's Tolling from the defenders'
// side). When the horn's time comes, the cohort of guarding knights NEAREST the
// necromancer rouses and marches on him. Each horn musters a bigger cohort, and
// the cadence shortens as the watch thins, so the last posts hunt YOU.
function stepToll(s: NecroState): void {
  if (s.elapsed < s.tollNext) return;
  const guards = s.knights
    .filter((e) => !e.dead && e.state === "guard")
    .map((e) => ({ e, d: (e.x - s.hero.x) ** 2 + (e.y - s.hero.y) ** 2 }))
    .sort((a, b) => a.d - b.d);
  const count = TOLL_ROUSE_BASE + s.tolls * TOLL_ROUSE_GROWTH;
  for (const { e } of guards.slice(0, count)) e.state = "engage";
  s.tolls++;
  s.tollFlash = s.elapsed + TOLL_FLASH_MS;
  const cleared = s.total ? s.kills / s.total : 0;
  s.tollNext = s.elapsed + TOLL_INTERVAL_MS * (1 - TOLL_ACCEL * cleared);
}

// The heartbeat readout for the HUD — pure, so the harness can assert it: the
// horn's countdown and the terror's spread.
function marchReadout(s: NecroState): string {
  const parts: string[] = [];
  const horn = Math.max(0, Math.ceil((s.tollNext - s.elapsed) / 1000));
  if (horn <= 6) parts.push(`Horn ${horn}s`);
  if (s.fervor > 0) parts.push(`Terror ×${(1 + FERVOR_DMG * s.fervor).toFixed(1)}`);
  return parts.join(" · ");
}

function stepKnights(s: NecroState, dt: number): void {
  const h = s.hero;
  const cleanup = aliveKnights(s) <= Math.ceil(s.total * CLEANUP_AGGRO_FRAC);

  // Rally pass — a standard-bearer's banner emboldens the watch around it. Recompute
  // each frame which knights stand within a living bearer's aura (transient, never
  // persisted); rallied knights swing faster/harder (read below) and slowly mend.
  // Fell the bearer and the buff collapses — the "kill the support first" read.
  const banners = s.knights.filter((b) => b.banner && !b.dead);
  for (const e of s.knights) {
    if (e.dead) continue;
    e.rallied = false;
    if (e.banner) continue; // a bearer doesn't rally itself
    for (const b of banners) {
      if ((b.x - e.x) ** 2 + (b.y - e.y) ** 2 <= BANNER_RADIUS ** 2) { e.rallied = true; break; }
    }
    if (e.rallied && e.hp < e.maxHp) e.hp = Math.min(e.maxHp, e.hp + (BANNER_HEAL * dt) / 1000);
  }

  for (const e of s.knights) {
    if (e.dead) continue;
    e.attackCd = Math.max(0, e.attackCd - dt);

    // Rouse on proximity of any threat (necromancer or minion), or the cleanup
    // sweep. Aggro never settles back to guarding.
    if (e.state === "guard") {
      const heroNear = (h.x - e.x) ** 2 + (h.y - e.y) ** 2 <= AGGRO_RADIUS ** 2;
      const minNear = nearestMinion(s, e.x, e.y, AGGRO_RADIUS) >= 0;
      if (cleanup || heroNear || minNear) e.state = "engage";
    }

    let dx: number, dy: number, speed: number;
    if (e.state === "engage") {
      // Target the nearest threat: the necromancer, or the nearest minion.
      const mi = nearestMinion(s, e.x, e.y, Infinity);
      let tx = h.x, ty = h.y;
      let targetMinion: Minion | null = null;
      const heroD = (h.x - e.x) ** 2 + (h.y - e.y) ** 2;
      if (mi >= 0) {
        const m = s.minions[mi];
        const minD = (m.x - e.x) ** 2 + (m.y - e.y) ** 2;
        if (minD < heroD) { tx = m.x; ty = m.y; targetMinion = m; }
      }
      dx = tx - e.x; dy = ty - e.y;
      const dist = Math.hypot(dx, dy) || 1;
      if (e.priest) {
        // A priest never melees. It channels holy mana, then locks a skeleton and a
        // beam builds (the windup) before the kill — a telegraph the player answers.
        // The rite breaks two ways: crowd the priest (skeletons near it slow the
        // channel), or stand the necromancer on the locked beam (the smite fails).
        // The necromancer's own life is never at risk — a foiled smite simply spends
        // the priest's mana and it recharges.
        if (e.smiteUntil != null) {
          // Mid-rite: the beam is building toward a locked skeleton. It lands or fails.
          const v = e.smiteTarget;
          const lost = !v || v.dead ||
            (v.x - e.x) ** 2 + (v.y - e.y) ** 2 > PRIEST_SMITE_RANGE ** 2;
          const blocked = !lost &&
            closestOnSegment(h.x, h.y, e.x, e.y, v!.x, v!.y).d <= PRIEST_BLOCK_HALF + HERO_RADIUS;
          if (lost || blocked) {
            e.smiteUntil = undefined; e.smiteTarget = null; e.mana = 0; // foiled — recharge
          } else if (s.elapsed >= e.smiteUntil) {
            killMinion(s, v!);
            s.smites.push({ x: v!.x, y: v!.y, until: s.elapsed + PRIEST_SMITE_MS });
            e.smiteUntil = undefined; e.smiteTarget = null; e.mana = 0; // spent
          }
        } else {
          // Channelling. A crowded priest charges slower (its concentration breaks).
          let crowd = 0;
          for (const m of s.minions) {
            if (m.dead) continue;
            if ((m.x - e.x) ** 2 + (m.y - e.y) ** 2 <= PRIEST_SWARM_RADIUS ** 2) crowd++;
          }
          e.mana = Math.min(1, (e.mana ?? 0) + dt / (PRIEST_CHARGE_MS * (1 + crowd * PRIEST_SWARM_SLOW)));
          if ((e.mana ?? 0) >= 1) {
            const si = nearestMinion(s, e.x, e.y, PRIEST_SMITE_RANGE);
            if (si >= 0) { e.smiteTarget = s.minions[si]; e.smiteUntil = s.elapsed + PRIEST_SMITE_WINDUP_MS; }
            // none in range: hold the full charge until a skeleton strays near
          }
        }
        dx /= dist; dy /= dist;
        speed = 0; // a channeling priest stands fast
      } else if (e.crossbow) {
        // A crossbowman never melees. It holds a standoff and looses a dodgeable
        // bolt at the nearest threat, then must reload. The counters: break line of
        // sight behind a barricade (a bolt is stopped by one, and it holds fire when
        // one stands between), bodyblock with the horde, or simply keep moving.
        e.shootCd = Math.max(0, (e.shootCd ?? 0) - dt);
        dx /= dist; dy /= dist;
        if (dist < CROSSBOW_STANDOFF) { dx = -dx; dy = -dy; speed = KNIGHT_SPEED; } // kite back
        else if (dist > CROSSBOW_RANGE) { speed = KNIGHT_SPEED; }                   // close to range
        else { speed = 0; }                                                          // hold and loose
        if (e.shootCd <= 0 && dist <= CROSSBOW_RANGE && !barricadeBetween(s, e.x, e.y, tx, ty)) {
          s.bolts.push({
            x: e.x, y: e.y, vx: dx * BOLT_SPEED, vy: dy * BOLT_SPEED,
            dmg: BOLT_DMG, until: s.elapsed + BOLT_TTL_MS,
          });
          e.shootCd = CROSSBOW_SHOOT_CD;
        }
      } else if (e.mender) {
        // A mender never melees. It holds a standoff and channels a strong heal into
        // the most-wounded knight in range, undoing the horde's chip damage — so kill
        // it first. Frail backline; kites away from a threat that closes on it.
        e.mending = false;
        let wi = -1, worst = 1;
        for (let i = 0; i < s.knights.length; i++) {
          const o = s.knights[i];
          if (o.dead || o === e || o.hp >= o.maxHp) continue;
          if ((o.x - e.x) ** 2 + (o.y - e.y) ** 2 > MENDER_RANGE ** 2) continue;
          const frac = o.hp / o.maxHp;
          if (frac < worst) { worst = frac; wi = i; }
        }
        if (wi >= 0) {
          const o = s.knights[wi];
          o.hp = Math.min(o.maxHp, o.hp + (MENDER_HEAL * dt) / 1000);
          e.mending = true; e.mendX = o.x; e.mendY = o.y;
        }
        dx /= dist; dy /= dist;
        if (dist < MENDER_STANDOFF) { dx = -dx; dy = -dy; speed = KNIGHT_SPEED; } // kite from a near threat
        else { speed = 0; }                                                        // else hold near the wounded
      } else if (e.marshal) {
        // A marshal charges: off cooldown and with a target in range it locks a
        // heading and DASHES; the impact deals heavy damage and a long knockback to
        // whatever it strikes (necromancer or skeleton), then it recovers. Between
        // charges it melees like a common knight. Punishes a clumped horde.
        e.chargeCd = Math.max(0, (e.chargeCd ?? 0) - dt);
        if ((e.chargeMs ?? 0) > 0) {
          // Mid-dash along the locked heading.
          e.chargeMs = Math.max(0, (e.chargeMs ?? 0) - dt);
          dx = e.chargeDx ?? 0; dy = e.chargeDy ?? 0; speed = MARSHAL_CHARGE_SPEED;
          const kd = Math.hypot(dx, dy) || 1;
          let struck = false;
          // Impact: the necromancer first, then any skeleton in the dash's path.
          if (h.hurt <= 0 && (h.x - e.x) ** 2 + (h.y - e.y) ** 2 <= (KNIGHT_RADIUS + HERO_RADIUS + 4) ** 2) {
            h.hp -= MARSHAL_IMPACT_DMG; s.hits++; h.hurt = HERO_IFRAMES_MS;
            const p = pushOut(s, h.x + (dx / kd) * MARSHAL_KNOCKBACK, h.y + (dy / kd) * MARSHAL_KNOCKBACK, HERO_RADIUS);
            h.x = p.x; h.y = p.y; struck = true;
          }
          if (!struck) {
            for (const m of s.minions) {
              if (m.dead) continue;
              if ((m.x - e.x) ** 2 + (m.y - e.y) ** 2 <= (KNIGHT_RADIUS + MINION_RADIUS + 4) ** 2) {
                m.hp -= MARSHAL_IMPACT_DMG; m.hit = s.elapsed + HIT_FLASH_MS;
                // Same courtesy as the hero-impact path above: the flung skeleton
                // is pushed out of solids rather than teleported into them.
                const mp = pushOut(s, m.x + (dx / kd) * MARSHAL_KNOCKBACK, m.y + (dy / kd) * MARSHAL_KNOCKBACK, MINION_RADIUS);
                m.x = mp.x; m.y = mp.y;
                if (m.hp <= 0) killMinion(s, m);
                struck = true; break;
              }
            }
          }
          if (struck || (e.chargeMs ?? 0) <= 0) { e.chargeMs = 0; e.chargeCd = MARSHAL_CHARGE_CD; } // recover
        } else {
          dx /= dist; dy /= dist;
          if ((e.chargeCd ?? 0) <= 0 && dist <= MARSHAL_CHARGE_RANGE) {
            e.chargeMs = MARSHAL_CHARGE_MS; e.chargeDx = dx; e.chargeDy = dy; speed = MARSHAL_CHARGE_SPEED; // begin a charge
          } else {
            // Between charges: a common-knight swing when adjacent.
            if (e.attackCd <= 0) {
              const reach = (targetMinion ? MINION_RADIUS : HERO_RADIUS) + KNIGHT_RADIUS + KNIGHT_ATTACK_REACH;
              if (dist <= reach) {
                if (targetMinion) {
                  targetMinion.hp -= KNIGHT_DMG; targetMinion.hit = s.elapsed + HIT_FLASH_MS;
                  if (targetMinion.hp <= 0) killMinion(s, targetMinion);
                } else if (h.hurt <= 0) {
                  h.hp -= KNIGHT_DMG; s.hits++; h.hurt = HERO_IFRAMES_MS;
                }
                e.attackCd = KNIGHT_ATTACK_CD;
              }
            }
            speed = KNIGHT_SPEED;
          }
        }
      } else {
        // Swing if in reach, off cooldown. A rallied knight (within a standard-
        // bearer's aura) bites harder and recovers faster.
        if (e.attackCd <= 0) {
          const dmg = (e.captain ? CAPTAIN_DMG : KNIGHT_DMG) * (e.rallied ? BANNER_DMG_MUL : 1);
          const cd = KNIGHT_ATTACK_CD * (e.rallied ? BANNER_HASTE : 1);
          if (targetMinion) {
            const reach = KNIGHT_RADIUS + MINION_RADIUS + KNIGHT_ATTACK_REACH;
            if (dist <= reach) {
              targetMinion.hp -= dmg;
              targetMinion.hit = s.elapsed + HIT_FLASH_MS;
              e.attackCd = cd;
              if (targetMinion.hp <= 0) killMinion(s, targetMinion);
            }
          } else {
            const reach = KNIGHT_RADIUS + HERO_RADIUS + KNIGHT_ATTACK_REACH;
            if (dist <= reach && h.hurt <= 0) {
              h.hp -= dmg;
              s.hits++;
              h.hurt = HERO_IFRAMES_MS;
              e.attackCd = cd;
              const kx = h.x - e.x, ky = h.y - e.y, kd = Math.hypot(kx, ky) || 1;
              const p = pushOut(s, h.x + (kx / kd) * HERO_KNOCKBACK, h.y + (ky / kd) * HERO_KNOCKBACK, HERO_RADIUS);
              h.x = p.x; h.y = p.y;
            }
          }
        }
        dx /= dist; dy /= dist;
        // Separation among fellow engagers so they form a line, not a stack.
        for (const o of s.knights) {
          if (o === e || o.dead || o.state !== "engage") continue;
          const ox = e.x - o.x, oy = e.y - o.y, od = Math.hypot(ox, oy);
          if (od > 0 && od < KNIGHT_SEP) { dx += (ox / od) * 0.7; dy += (oy / od) * 0.7; }
        }
        const mlen = Math.hypot(dx, dy) || 1; dx /= mlen; dy /= mlen;
        speed = KNIGHT_SPEED;
      }
    } else {
      // Guard: drift along the heading, re-rolling on a timer; steer home if the
      // leash is taut so a guard never strays far from its post.
      e.wanderTimer -= dt;
      if (e.wanderTimer <= 0) {
        e.wanderAngle += (Math.random() - 0.5) * 1.6;
        e.wanderTimer = KNIGHT_WANDER_RETARGET_MS * (0.5 + Math.random());
      }
      const lx = e.x - e.homeX, ly = e.y - e.homeY;
      if (lx * lx + ly * ly > KNIGHT_LEASH ** 2) e.wanderAngle = Math.atan2(-ly, -lx);
      dx = Math.cos(e.wanderAngle); dy = Math.sin(e.wanderAngle);
      speed = KNIGHT_WANDER_SPEED;
    }
    e.vx = dx * speed; e.vy = dy * speed;
    const p = pushOut(s, e.x + (e.vx * dt) / 1000, e.y + (e.vy * dt) / 1000, KNIGHT_RADIUS);
    e.x = p.x; e.y = p.y;

    // A knight brushing a desecrated house re-blesses (reconsecrates) it back to
    // standing — unless the village's own ground forbids it (none here; mirror of
    // the shrine-protection seam, kept simple). Inversion of snuffDwelling.
    const sr2 = (KNIGHT_RADIUS + RECONSECRATE_REACH) ** 2;
    for (const n of s.scenery) {
      if (n.kind !== "house" || !n.desecrated) continue;
      if ((n.x - e.x) ** 2 + (n.y - e.y) ** 2 > sr2) continue;
      reconsecrateHouse(s, n);
    }
  }
}

// Fly the crossbowmen's bolts (Necro's only projectiles). Each travels straight and
// is consumed by the first thing it strikes — the necromancer (gated by i-frames,
// with knockback, like a melee blow), a skeleton (damage, may kill), or a barricade
// (broken line of sight). It also fades on its TTL or once off the map. Dodgeable:
// keep moving or put a wall between you and the volley.
function stepBolts(s: NecroState, dt: number): void {
  if (!s.bolts.length) return;
  const h = s.hero;
  const live: Bolt[] = [];
  for (const b of s.bolts) {
    if (b.until <= s.elapsed) continue;
    const nx = b.x + (b.vx * dt) / 1000, ny = b.y + (b.vy * dt) / 1000;
    if (nx < 0 || ny < 0 || nx > s.w || ny > s.h) continue; // flew off the map
    if (barricadeBetween(s, b.x, b.y, nx, ny)) continue;    // struck a barricade — stopped
    let hit = false;
    // The necromancer.
    if (h.hurt <= 0 && (h.x - nx) ** 2 + (h.y - ny) ** 2 <= HERO_RADIUS ** 2) {
      h.hp -= b.dmg;
      s.hits++;
      h.hurt = HERO_IFRAMES_MS;
      const kx = b.vx, ky = b.vy, kd = Math.hypot(kx, ky) || 1;
      const p = pushOut(s, h.x + (kx / kd) * HERO_KNOCKBACK, h.y + (ky / kd) * HERO_KNOCKBACK, HERO_RADIUS);
      h.x = p.x; h.y = p.y;
      hit = true;
    }
    // A skeleton in the way.
    if (!hit) {
      for (const m of s.minions) {
        if (m.dead) continue;
        if ((m.x - nx) ** 2 + (m.y - ny) ** 2 <= (MINION_RADIUS + 2) ** 2) {
          m.hp -= b.dmg;
          m.hit = s.elapsed + HIT_FLASH_MS;
          if (m.hp <= 0) killMinion(s, m);
          hit = true;
          break;
        }
      }
    }
    if (hit) continue;
    b.x = nx; b.y = ny;
    live.push(b);
  }
  s.bolts = live;
}

// Raze a standing house to desecrated ground: count it, mend the horde, and (the
// inversion of the parent's kindle) leave it razed so it may rise into a totem. A
// still-scarred (re-blessed) house resists the horde (no re-razing). The single
// raze path, so the minion proximity and the altar burst raze a house identically.
function desecrateHouse(s: NecroState, n: ArenaNode, heal: number): void {
  if (n.kind !== "house" || n.desecrated) return;
  if (n.reconsecrated && n.reconsecrated > s.elapsed) return; // the scar still bars re-razing
  n.desecrated = true; n.desecAt = s.elapsed; n.risen = false; n.reconsecrated = 0;
  s.desecCount++;
  s.souls += SOUL_PER_RAZE + s.perkMods.soulPerRaze; // a razed house feeds the carrier (Carrion Feast: +1)
  if (heal) {
    // The village rallies the horde only up to HEAL_CAP·maxHp; distribute the
    // mend across living minions so razing keeps a swarm on its feet. Carrion Feast
    // (a perk) deepens the mend.
    const live = s.minions.filter((m) => !m.dead);
    if (live.length) {
      const each = heal * s.perkMods.desecHealMul; // heal each living minion a little (clamped to its cap)
      for (const m of live) {
        const ceil = Math.max(m.hp, m.maxHp * HEAL_CAP);
        m.hp = Math.min(ceil, m.hp + each);
      }
    }
  }
}

// Re-bless a desecrated house back to standing: scar the ground (a deadline that
// bars re-razing for a while) and tally the loss. The inversion of snuffDwelling.
function reconsecrateHouse(s: NecroState, n: ArenaNode): void {
  if (n.kind !== "house" || !n.desecrated) return;
  n.desecrated = false; n.risen = false;
  n.reconsecrated = s.elapsed + RECONSECRATE_MS;
  if (s.desecCount > 0) s.desecCount--;
  s.reconsecrated++;
}

// Is the point over a re-blessed house's lingering scar? (Visual reach + tests —
// the re-raze bar itself lives in desecrateHouse.)
function nearScar(s: NecroState, x: number, y: number): boolean {
  for (const n of s.scenery) {
    if (n.kind !== "house" || !n.reconsecrated || n.reconsecrated <= s.elapsed) continue;
    if ((x - n.x) ** 2 + (y - n.y) ** 2 <= SCAR_RADIUS ** 2) return true;
  }
  return false;
}

// Houses razed long enough RISE into bone-totem ally emitters; and a risen totem
// burns the knights around it every frame on its own (autonomous — no charge gate,
// the inversion of the awakened-dwelling pulse). Run each frame.
function stepHouses(s: NecroState, dt: number): void {
  const tr2 = TOTEM_RADIUS ** 2;
  const tdmg = (TOTEM_DMG * dt) / 1000;
  for (const n of s.scenery) {
    if (n.kind !== "house" || !n.desecrated) continue;
    if (!n.risen && n.desecAt !== undefined && s.elapsed - n.desecAt >= HOUSE_RISE_MS) {
      n.risen = true;
    }
    if (!n.risen) continue;
    for (const e of s.knights) {
      if (e.dead) continue;
      if ((e.x - n.x) ** 2 + (e.y - n.y) ** 2 <= tr2) hurtKnight(s, e, tdmg);
    }
  }
}

// Minions razing houses: a minion within reach of a standing, non-reblessed house
// razes it (mending the horde). Mirror of the dwelling-kindle pass, body-driven.
function stepDesecrate(s: NecroState): void {
  for (const n of s.scenery) {
    if (n.kind !== "house" || n.desecrated) continue;
    if (n.reconsecrated && n.reconsecrated > s.elapsed) continue;
    const rr = (MINION_RADIUS + DESEC_REACH) ** 2;
    for (const m of s.minions) {
      if (m.dead) continue;
      if ((n.x - m.x) ** 2 + (n.y - m.y) ** 2 <= rr) { desecrateHouse(s, n, DESEC_HEAL); break; }
    }
  }
}

// An altar fires its one-shot blood-burst when the necromancer stands beside it: a
// wide burst that fells/wounds every knight and razes every house in reach, then
// the altar is spent. The inversion of the parent's press cascade.
function stepAltar(s: NecroState): void {
  const h = s.hero;
  for (const n of s.scenery) {
    if (n.kind !== "altar" || n.spent) continue;
    const rr = (ALTAR_TRIGGER_REACH + (OBSTACLE_RADIUS.altar || 0)) ** 2;
    if ((n.x - h.x) ** 2 + (n.y - h.y) ** 2 > rr) continue;
    n.spent = true;
    const br2 = ALTAR_BURST_R ** 2;
    for (const e of s.knights) {
      if (e.dead) continue;
      if ((e.x - n.x) ** 2 + (e.y - n.y) ** 2 <= br2) hurtKnight(s, e, ALTAR_BURST_DMG);
    }
    for (const d of s.scenery) {
      if (d.kind !== "house" || d.desecrated) continue;
      if ((d.x - n.x) ** 2 + (d.y - n.y) ** 2 <= br2) desecrateHouse(s, d, 0);
    }
    s.raises.push({ x: n.x, y: n.y, r: ALTAR_BURST_R, until: s.elapsed + 360 });
  }
}

// Gather any soul-wisp the necromancer has walked onto: souls += WISP_SOULS. Then
// retire faded (or gathered) wisps. The inversion of the parent's ember motes.
function stepWisps(s: NecroState): void {
  if (!s.wisps.length) return;
  const h = s.hero;
  const rr = (HERO_RADIUS + WISP_RADIUS) ** 2;
  for (const w of s.wisps) {
    if (w.until <= s.elapsed) continue;
    if ((w.x - h.x) ** 2 + (w.y - h.y) ** 2 <= rr) {
      w.until = 0; // consumed
      s.souls += WISP_SOULS;
    }
  }
  s.wisps = s.wisps.filter((w) => w.until > s.elapsed);
}

// Gather any death-mote the necromancer has walked onto: it grants no souls — it
// sets the horde alight, opening a FRENZY_MS window of haste + harder bite read in
// stepMinions. Then retire faded (or gathered) motes. Mirror of the Vigil's ember
// surge, inverted from a hero buff to a horde buff.
function stepMotes(s: NecroState): void {
  if (!s.motes.length) return;
  const h = s.hero;
  const rr = (HERO_RADIUS + MOTE_RADIUS) ** 2;
  for (const m of s.motes) {
    if (m.until <= s.elapsed) continue;
    if ((m.x - h.x) ** 2 + (m.y - h.y) ** 2 <= rr) {
      m.until = 0; // consumed
      h.frenzyUntil = s.elapsed + FRENZY_MS;
    }
  }
  s.motes = s.motes.filter((m) => m.until > s.elapsed);
}

// Death-miasmas left by fallen Plague skeletons: each gnaws the knights standing in
// it every frame for its lifetime (autonomous, like a totem pulse), then fades.
// Damage routes through hurtKnight so a paladin's plate still holds. Run each frame.
function stepMiasma(s: NecroState, dt: number): void {
  if (!s.miasmas.length) return;
  const dmg = (PLAGUE_CLOUD_DPS * dt) / 1000;
  for (const c of s.miasmas) {
    if (c.until <= s.elapsed) continue;
    const r2 = c.r ** 2;
    for (const e of s.knights) {
      if (e.dead) continue;
      if ((e.x - c.x) ** 2 + (e.y - c.y) ** 2 <= r2) hurtKnight(s, e, dmg);
    }
  }
  s.miasmas = s.miasmas.filter((c) => c.until > s.elapsed);
}

// One slice of march time, analogous to pentagram's stepCombat: integrate the
// necromancer from the input vector, raise minions at graves, move the horde, move
// the watch, resolve the house layer and altar burst, gather wisps, and check the
// terminal states.
function stepMarch(s: NecroState, dt: number, move: Move): void {
  if (s.phase !== "march") return;
  s.elapsed += dt;
  const h = s.hero;

  // Travelling along a cleared causeway runs the necromancer swift; off it, normal.
  const onPath = s.causeways.some(
    (p) => closestOnSegment(h.x, h.y, p.x1, p.y1, p.x2, p.y2).d <= CAUSEWAY_HALF,
  );
  // Spreading terror quickens the necromancer's stride — press the rout.
  const speed = HERO_SPEED * (1 + FERVOR_SPEED * s.fervor) * (onPath ? CAUSEWAY_BOOST : 1);
  h.vx = move.x * speed;
  h.vy = move.y * speed;
  {
    const p = pushOut(s, h.x + (h.vx * dt) / 1000, h.y + (h.vy * dt) / 1000, HERO_RADIUS);
    h.x = p.x; h.y = p.y;
  }
  if (h.hurt > 0) h.hurt = Math.max(0, h.hurt - dt);

  // Terror fades once its kill-window lapses — a rout must be PRESSED to spread.
  if (s.fervor > 0 && s.elapsed > s.fervorUntil) {
    s.fervor = Math.max(0, s.fervor - dt / FERVOR_DECAY_MS);
  }

  // The raising-pentagram inscribes while the necromancer holds still and bleeds
  // away as he marches; only an inscribed sigil raises the dead (see stepRaise).
  const chargeMs = PENTA_CHARGE_MS * s.rite.chargeMul; // a heavier rite inscribes slower
  if (Math.hypot(h.vx, h.vy) < HERO_STILL_MAXSPEED) {
    h.charge = Math.min(1, h.charge + dt / chargeMs);
    // Past a full inscription, the held stand banks an overcharge — the next raise
    // erupts as a champion (stepRaise). The deeper play is to hold the stand longer.
    if (h.charge >= 1) h.overcharge = Math.min(1, h.overcharge + dt / PENTA_OVERCHARGE_MS);
  } else {
    h.charge = Math.max(0, h.charge - dt / chargeMs);
    h.overcharge = 0; // marching spends the banked overcharge back to nothing
  }
  h.angle = (h.angle + dt * PENTA_SPIN) % 360;

  // The patient soul-seep: when the carrier has run low, the dead trickle a few
  // souls back so a grave is never permanently useless — but only up to a floor,
  // never enough to replace felling knights and razing houses.
  const regenFloor = SOUL_REGEN_TO + s.perkMods.soulRegenTo; // Gravecaller deepens the well
  if (s.souls < regenFloor) {
    s.soulRegen += dt;
    if (s.soulRegen >= SOUL_REGEN_MS) { s.souls += 1; s.soulRegen = 0; }
  } else {
    s.soulRegen = 0;
  }

  stepRaise(s);        // an inscribed sigil over a grave raises skeletons (costs souls)
  stepWisps(s);        // gather any soul-wisp underfoot
  stepMotes(s);        // gather any death-mote underfoot (frenzies the horde)
  stepToll(s);         // the village horn: muster a marching cohort on its cadence
  stepMinions(s, dt);  // the horde follows / auto-targets the watch
  stepKnights(s, dt);  // the watch guards / engages the horde and the necromancer
  stepBolts(s, dt);    // crossbowmen's loosed bolts fly and strike (or are walled off)
  stepDesecrate(s);    // minions raze the houses they reach (heals the horde)
  stepHouses(s, dt);   // razed houses rise into totems; totems burn the watch
  stepAltar(s);        // an altar by the necromancer fires its one-shot burst
  stepMiasma(s, dt);   // plague clouds from fallen Plague skeletons gnaw the watch

  // Retire spent FX (cheap; only when any are live).
  if (s.raises.length) s.raises = s.raises.filter((r) => r.until > s.elapsed);
  if (s.smites.length) s.smites = s.smites.filter((f) => f.until > s.elapsed);

  // Lay the fallen to rest: killMinion only flags a corpse (so on-death powers fire
  // exactly once); pruning here keeps a long march's separation loops and render
  // from wading through an ever-growing boneyard. Live references held across
  // frames (a priest's smiteTarget) are object refs that re-check .dead, so
  // dropping corpses from the array is safe.
  if (s.minions.some((m) => m.dead)) s.minions = s.minions.filter((m) => !m.dead);

  // Terminal: the necromancer falls first; else the whole watch is overrun.
  if (h.hp <= 0) { h.hp = 0; s.phase = "lost"; }
  else if (s.knights.every((e) => e.dead)) { s.phase = "won"; } // the village is overrun
}

// ---------- Sprites (reused pattern from app.ts / pentagram.ts) ----------

const svgNS = "http://www.w3.org/2000/svg";

function el<K extends keyof SVGElementTagNameMap>(
  tag: K, attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const e = document.createElementNS(svgNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

const LOW_FX = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

// The base sprites this spinoff draws. Scenery uses the house (standing/
// desecrated/totem/reconsecrated)/well/altar/grave art; the necromancer is its own
// sprite; the knights have guard/engage faces; the minion is a skeleton.
const SPRITE_NAMES = [
  "ground", "house-standing", "house-desecrated", "house-totem", "house-reconsecrated",
  "well", "altar", "grave", "grave-spent",
  // Tiled terrain laid along a segment: barricade (the linear blocker) + causeway
  // (the speed lane). Universal — never a village re-skin. Render falls back to
  // procedural lines when the PNG is absent.
  "barricade", "causeway",
  "knight-guard", "knight-engage", "skeleton", "necromancer",
  // Per-rite skeleton kinds — each raising-rite calls up its own. They fall back to
  // the base "skeleton" when absent, so they are NOT yet in sw.js (added when shipped).
  "skeleton-brute", "skeleton-wight", "skeleton-revenant",
  // The priest — a mana-channelling enemy caster. Falls back to the knight art when
  // absent, so it is NOT yet in sw.js (added when the sprite ships).
  "priest",
] as const;

// Which sprites a village may re-skin (art/<villageId>/<name>.png) — the built
// world. The four house states + well + altar match the parent's re-skinnable set.
const CITY_SPRITES = new Set<string>([
  "ground", "house-standing", "house-desecrated", "house-totem", "house-reconsecrated",
  "well", "altar",
]);

const sprites = new Set<string>();
const probedCities = new Set<string>();

function loadSprites(onChange: () => void): void {
  if (typeof Image === "undefined") return; // headless harness
  for (const name of SPRITE_NAMES) {
    const img = new Image();
    img.onload = () => { sprites.add(name); onChange(); };
    img.src = `art/${name}.png`;
  }
}

function loadCitySprites(cityId: string, onChange: () => void): void {
  if (typeof Image === "undefined" || probedCities.has(cityId)) return;
  probedCities.add(cityId);
  for (const name of CITY_SPRITES) {
    const img = new Image();
    img.onload = () => { sprites.add(`${cityId}/${name}`); onChange(); };
    img.src = `art/${cityId}/${name}.png`;
  }
}

function spriteFor(level: LevelDef, name: string): string | null {
  if (CITY_SPRITES.has(name)) {
    const ck = `${level.id}/${name}`;
    if (sprites.has(ck)) return ck;
  }
  return sprites.has(name) ? name : null;
}

function spriteImage(
  key: string, x: number, y: number, size: number, opacity: number,
): SVGImageElement {
  return el("image", {
    href: `art/${key}.png`,
    x: x - size / 2, y: y - size / 2, width: size, height: size,
    opacity, mask: "url(#spriteFade)",
  });
}

// A tileable terrain texture (causeway / barricade) laid along a segment: a rect
// the length of the segment, exactly one tile tall, rotated to its heading and
// filled with a horizontally-tiling pattern. Used only when the PNG has loaded —
// callers fall back to the procedural lines otherwise.
function tiledSegment(patId: string, seg: Segment, thick: number, opacity: number): SVGRectElement {
  const len = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1);
  const ang = Math.atan2(seg.y2 - seg.y1, seg.x2 - seg.x1) * 180 / Math.PI;
  return el("rect", {
    x: 0, y: 0, width: len, height: thick, fill: `url(#${patId})`, opacity,
    transform: `translate(${seg.x1.toFixed(1)} ${seg.y1.toFixed(1)}) rotate(${ang.toFixed(2)}) translate(0 ${(-thick / 2).toFixed(1)})`,
  });
}

// The raising-pentagram's five-pointed star, as an SVG path centred on (cx,cy).
// Pure geometry (mirrors pentagram.ts's, but this module shares nothing with it):
// five rim points stepped by 72°, joined in the 0-2-4-1-3 star order and closed.
function pentagramPath(cx: number, cy: number, r: number, rotDeg: number): string {
  const pts: [number, number][] = [];
  for (let i = 0; i < 5; i++) {
    const a = ((-90 + rotDeg + i * 72) * Math.PI) / 180;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  const order = [0, 2, 4, 1, 3];
  let d = `M${pts[order[0]][0].toFixed(1)} ${pts[order[0]][1].toFixed(1)} `;
  for (let i = 1; i < 5; i++) d += `L${pts[order[i]][0].toFixed(1)} ${pts[order[i]][1].toFixed(1)} `;
  return d + "Z";
}

// ---------- Render (reads NecroState; wholesale rebuild each frame) ----------

// Built once: filters/gradients + the camera group. Adds the necrotic #necro
// palette (cold green/violet) in place of the parent's warm flame.
function scaffold(svg: SVGSVGElement): SVGGElement {
  svg.innerHTML = "";
  const defs = el("defs", {});
  defs.innerHTML = `
    <filter id="glow" x="-120%" y="-120%" width="340%" height="340%">
      <feGaussianBlur stdDeviation="3.2" result="b"/>
      <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
    <filter id="bloom" x="-200%" y="-200%" width="500%" height="500%">
      <feGaussianBlur stdDeviation="11"/>
    </filter>
    <radialGradient id="haloRise">
      <stop offset="0%" stop-color="#d8ffe6" stop-opacity="1"/>
      <stop offset="28%" stop-color="#7affb0" stop-opacity="0.5"/>
      <stop offset="100%" stop-color="#7affb0" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="necro">
      <stop offset="0%" stop-color="#b9ffd0" stop-opacity="0.35"/>
      <stop offset="48%" stop-color="#3cff8a" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#7a3cff" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="wisp">
      <stop offset="0%" stop-color="#e6fff0" stop-opacity="1"/>
      <stop offset="45%" stop-color="#7affb0" stop-opacity="0.7"/>
      <stop offset="100%" stop-color="#7affb0" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="spriteFadeGrad">
      <stop offset="0%" stop-color="#fff"/>
      <stop offset="58%" stop-color="#fff"/>
      <stop offset="98%" stop-color="#fff" stop-opacity="0"/>
    </radialGradient>
    <mask id="spriteFade" maskContentUnits="objectBoundingBox">
      <circle cx="0.5" cy="0.5" r="0.5" fill="url(#spriteFadeGrad)"/>
    </mask>
    <pattern id="groundPat" patternUnits="userSpaceOnUse" width="512" height="512">
      <image href="art/ground.png" width="512" height="512"/>
    </pattern>
    <pattern id="causewayPat" patternUnits="userSpaceOnUse" width="${CAUSEWAY_HALF * 2}" height="${CAUSEWAY_HALF * 2}">
      <image href="art/causeway.png" width="${CAUSEWAY_HALF * 2}" height="${CAUSEWAY_HALF * 2}"/>
    </pattern>
    <pattern id="barricadePat" patternUnits="userSpaceOnUse" width="${BARRICADE_VIS_THICK}" height="${BARRICADE_VIS_THICK}">
      <image href="art/barricade.png" width="${BARRICADE_VIS_THICK}" height="${BARRICADE_VIS_THICK}"/>
    </pattern>`;
  svg.appendChild(defs);
  const cam = el("g", {});
  svg.appendChild(cam);
  return cam;
}

const SCENERY_SPRITE: Record<NodeKind, string> = {
  house: "house-standing", well: "well", altar: "altar", grave: "grave",
};
const SCENERY_SIZE: Record<NodeKind, number> = {
  house: 46, well: 44, altar: 56, grave: 44,
};

// Resolve a node's sprite name from its live state: a house shows its standing/
// desecrated/totem/reconsecrated face (a still-active scar reads reconsecrated); a
// grave shows its spent face once emptied; wells/altars their base (a spent altar
// just dims). Each state sprite falls back to its base when the PNG isn't loaded,
// so missing art never drops a node to a bare rect.
function scenerySprite(s: NecroState, n: ArenaNode): string {
  switch (n.kind) {
    case "house":
      if (n.desecrated) return n.risen ? "house-totem" : "house-desecrated";
      if (n.reconsecrated && n.reconsecrated > s.elapsed && sprites.has("house-reconsecrated")) return "house-reconsecrated";
      return "house-standing";
    case "grave":
      return n.graveSpent && sprites.has("grave-spent") ? "grave-spent" : "grave";
    default:
      return SCENERY_SPRITE[n.kind];
  }
}

function render(s: NecroState, layer: SVGGElement): void {
  layer.innerHTML = "";

  // Ground — the village's tiled floor (or solid gloom if the art isn't loaded).
  const hasGround = sprites.has("ground");
  layer.appendChild(el("rect", {
    x: 0, y: 0, width: s.w, height: s.h,
    fill: hasGround ? "url(#groundPat)" : "#0a0f0c", opacity: hasGround ? 0.5 : 1,
  }));

  // Causeways — open lanes drawn on the ground beneath the built world.
  const hasCauseway = sprites.has("causeway");
  for (const p of s.causeways) {
    if (hasCauseway) {
      layer.appendChild(tiledSegment("causewayPat", p, CAUSEWAY_HALF * 2, 0.7));
      continue;
    }
    layer.appendChild(el("line", {
      x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2,
      stroke: "#1c2a1c", "stroke-width": CAUSEWAY_HALF * 2,
      "stroke-linecap": "round", opacity: 0.45,
    }));
    layer.appendChild(el("line", {
      x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2,
      stroke: "#3a5a40", "stroke-width": 3,
      "stroke-linecap": "round", "stroke-dasharray": "10 14", opacity: 0.4,
    }));
  }

  // Barricades — walls strung between posts, drawn beneath the built world.
  const hasBarricade = sprites.has("barricade");
  for (const f of s.barricades) {
    if (hasBarricade) {
      layer.appendChild(tiledSegment("barricadePat", f, BARRICADE_VIS_THICK, 0.95));
      continue;
    }
    layer.appendChild(el("line", {
      x1: f.x1, y1: f.y1, x2: f.x2, y2: f.y2,
      stroke: "#0f1510", "stroke-width": BARRICADE_HALF * 2,
      "stroke-linecap": "round", opacity: 0.92,
    }));
    layer.appendChild(el("line", {
      x1: f.x1, y1: f.y1, x2: f.x2, y2: f.y2,
      stroke: "#3f4a3a", "stroke-width": 2.5,
      "stroke-linecap": "round", opacity: 0.7,
    }));
  }

  // Can the necromancer raise at all right now? Souls in hand for at least one
  // pulse of the equipped rite, and the horde under its cap. When he can't, every
  // open grave dims — so a grave that won't answer reads as "no souls", not broken.
  const raiseCost = Math.max(1, Math.round(RAISE_COST * s.rite.soulMul));
  const canRaiseNow = s.souls >= raiseCost && aliveMinions(s) < MINION_CAP;

  // Scenery — the built world. A desecrated house glows necrotic green; a risen
  // totem shows its emitter reach; a re-blessed house's scar marks the ground.
  for (const n of s.scenery) {
    const solid = OBSTACLE_KINDS.has(n.kind);
    // A re-blessed house's lingering scar — a pool of consecrated (holy) ground.
    if (n.kind === "house" && n.reconsecrated && n.reconsecrated > s.elapsed) {
      const life = (n.reconsecrated - s.elapsed) / RECONSECRATE_MS;
      layer.appendChild(el("circle", { cx: n.x, cy: n.y, r: SCAR_RADIUS, fill: "#1a2a20", opacity: 0.3 * life }));
      layer.appendChild(el("circle", {
        cx: n.x, cy: n.y, r: SCAR_RADIUS * 0.7, fill: "none",
        stroke: "#cfe8d8", "stroke-width": 1, "stroke-dasharray": "4 10", opacity: 0.3 * life,
      }));
    }
    if (n.kind === "house" && n.desecrated) {
      const halo = n.risen ? 32 + 6 * Math.sin(s.elapsed / 220) : 30;
      layer.appendChild(el("circle", { cx: n.x, cy: n.y, r: halo, fill: "url(#haloRise)", opacity: n.risen ? 0.85 : 0.7 }));
      if (n.risen) {
        layer.appendChild(el("circle", {
          cx: n.x, cy: n.y, r: TOTEM_RADIUS, fill: "none",
          stroke: "#7affb0", "stroke-width": 1.2, opacity: 0.2,
        }));
      }
    }
    // An open grave glows while it still holds dead to raise. A grave you can
    // raise from *right now* (souls in hand, horde not capped, off its brief
    // cooldown) pulses a bright ring in the equipped rite's hue; one you can't
    // sits dim — so empty souls read as "wait", not as a dead grave.
    if (n.kind === "grave" && !n.graveSpent) {
      const offCooldown = s.elapsed - (n.desecAt ?? -Infinity) >= GRAVE_COOLDOWN_MS;
      const ready = canRaiseNow && offCooldown;
      layer.appendChild(el("circle", {
        cx: n.x, cy: n.y, r: 26, fill: "url(#necro)", opacity: ready ? 0.5 : 0.16,
      }));
      if (ready) {
        const pulse = 1 + 0.12 * Math.sin(s.elapsed / 180);
        layer.appendChild(el("circle", {
          cx: n.x, cy: n.y, r: 23 * pulse, fill: "none", stroke: s.rite.ring,
          "stroke-width": 1.6, opacity: 0.55, filter: LOW_FX ? "url(#glow)" : "url(#bloom)",
        }));
      }
    }
    const spriteName = scenerySprite(s, n);
    const key = spriteFor(s.level, spriteName);
    const op = solid ? (n.spent ? 0.4 : 1) : (n.kind === "grave" && n.graveSpent ? 0.4 : 0.6);
    if (key) {
      layer.appendChild(spriteImage(key, n.x, n.y, SCENERY_SIZE[n.kind], op));
    } else {
      // Procedural fallback so the game is playable with zero PNGs. Each kind reads
      // distinctly: houses as homes, wells/altars as solid blocks, graves as mounds.
      const fill =
        n.kind === "grave" ? (n.graveSpent ? "#181c18" : "#16241a")
          : n.kind === "house" ? (n.desecrated ? (n.risen ? "#0e2018" : "#16261c") : "#1c1f18")
            : "#14180f"; // well / altar
      const stroke =
        n.kind === "grave" ? "#5affa0"
          : n.kind === "house" ? (n.desecrated ? "#7affb0" : "#5a6a4a")
            : "#6a7a5a";
      layer.appendChild(el("rect", {
        x: n.x - 9, y: n.y - 9, width: 18, height: 18, rx: 2,
        fill, stroke, "stroke-width": 1, opacity: solid ? (n.spent ? 0.5 : 0.95) : 0.8,
      }));
    }
    if (solid) {
      layer.appendChild(el("circle", {
        cx: n.x, cy: n.y, r: (OBSTACLE_RADIUS[n.kind] || 0),
        fill: "none", stroke: "#3a4a30", "stroke-width": 1.5, opacity: 0.4,
      }));
    }
  }

  // Soul-wisps — bright gatherable motes a felled knight left behind. They pulse
  // and fade. Procedural only (no PNG).
  for (const w of s.wisps) {
    const life = Math.max(0, (w.until - s.elapsed) / WISP_TTL_MS);
    if (life <= 0) continue;
    const pulse = 1 + 0.25 * Math.sin(s.elapsed / 140);
    layer.appendChild(el("circle", {
      cx: w.x, cy: w.y, r: 13 * pulse, fill: "url(#wisp)",
      opacity: Math.min(1, 0.4 + life), filter: LOW_FX ? "url(#glow)" : "url(#bloom)",
    }));
    layer.appendChild(el("circle", { cx: w.x, cy: w.y, r: 3.0, fill: "#e6fff0" }));
  }

  // Death-motes — a hotter, blood-red drop than a soul-wisp; gathering one frenzies
  // the horde. Pulse faster so they read as "grab me". Procedural only.
  for (const m of s.motes) {
    const life = Math.max(0, (m.until - s.elapsed) / MOTE_TTL_MS);
    if (life <= 0) continue;
    const pulse = 1 + 0.3 * Math.sin(s.elapsed / 90);
    layer.appendChild(el("circle", {
      cx: m.x, cy: m.y, r: 12 * pulse, fill: "#c41e2a",
      opacity: Math.min(1, 0.4 + life), filter: LOW_FX ? "url(#glow)" : "url(#bloom)",
    }));
    layer.appendChild(el("circle", { cx: m.x, cy: m.y, r: 3.2, fill: "#ffd0c0" }));
  }

  // Death-miasmas — sickly green plague clouds a fallen Plague skeleton burst into,
  // gnawing the watch within. They breathe and fade. Procedural only.
  for (const c of s.miasmas) {
    const life = Math.max(0, (c.until - s.elapsed) / PLAGUE_CLOUD_MS);
    if (life <= 0) continue;
    const breathe = 0.92 + 0.08 * Math.sin(s.elapsed / 200);
    layer.appendChild(el("circle", {
      cx: c.x, cy: c.y, r: c.r * breathe, fill: "#6fae28",
      opacity: 0.16 + 0.18 * life, filter: LOW_FX ? "url(#glow)" : "url(#bloom)",
    }));
    layer.appendChild(el("circle", {
      cx: c.x, cy: c.y, r: c.r * breathe, fill: "none",
      stroke: "#9bd84a", "stroke-width": 1.5, opacity: 0.4 * life,
    }));
  }

  // Raise-burst rings — a quick necrotic eruption where the dead clawed up (or an
  // altar burst), fading as it expands. Procedural only.
  for (const r of s.raises) {
    const life = Math.max(0, (r.until - s.elapsed) / 360);
    if (life <= 0) continue;
    layer.appendChild(el("circle", {
      cx: r.x, cy: r.y, r: r.r * (1.0 + (1 - life) * 0.5),
      fill: "none", stroke: "#7affb0", "stroke-width": 3 + 4 * life,
      opacity: 0.6 * life, filter: LOW_FX ? "url(#glow)" : "url(#bloom)",
    }));
  }

  // Smite flashes — a priest's holy light unmaking a skeleton. White-gold, quick.
  for (const f of s.smites) {
    const life = Math.max(0, (f.until - s.elapsed) / PRIEST_SMITE_MS);
    if (life <= 0) continue;
    const fx: Record<string, string> = LOW_FX ? {} : { filter: "url(#bloom)" };
    layer.appendChild(el("circle", {
      cx: f.x, cy: f.y, r: 10 + (1 - life) * 26, fill: "none",
      stroke: "#fff6d8", "stroke-width": 2 + 3 * life, opacity: 0.85 * life, ...fx,
    }));
    layer.appendChild(el("circle", {
      cx: f.x, cy: f.y, r: 6 * (0.6 + life), fill: "#fffbe6", opacity: life, ...fx,
    }));
  }

  // Bolts in flight — a crossbowman's loosed quarrels. A short steel streak along
  // the line of travel with a bright head. Procedural only.
  for (const b of s.bolts) {
    const len = Math.hypot(b.vx, b.vy) || 1;
    const ux = b.vx / len, uy = b.vy / len;
    const fx: Record<string, string> = LOW_FX ? {} : { filter: "url(#glow)" };
    layer.appendChild(el("line", {
      x1: b.x - ux * 9, y1: b.y - uy * 9, x2: b.x + ux * 5, y2: b.y + uy * 5,
      stroke: "#e8efd8", "stroke-width": 2, "stroke-linecap": "round", opacity: 0.9, ...fx,
    }));
    layer.appendChild(el("circle", { cx: b.x + ux * 5, cy: b.y + uy * 5, r: 2.2, fill: "#fff6d8", ...fx }));
  }

  // Knights — the village watch. Engaging ones draw full; guards lurk faint.
  const knightKey = sprites.has("knight-engage")
    ? "knight-engage" : sprites.has("knight-guard") ? "knight-guard" : null;
  const guardKey = sprites.has("knight-guard") ? "knight-guard" : knightKey;
  const priestKey = sprites.has("priest") ? "priest" : null;
  for (const e of s.knights) {
    if (e.dead) continue;
    const op = e.state === "engage" ? 1 : 0.6;
    const flash = e.hit > s.elapsed ? Math.max(0, (e.hit - s.elapsed) / HIT_FLASH_MS) : 0;
    const sz = (e.captain || e.paladin ? 58 : e.banner || e.marshal ? 54 : e.priest || e.mender ? 50 : 44) * (1 + flash * 0.18);
    // A priest draws its own sprite when shipped, else falls back to the knight art.
    const useKey = e.priest && priestKey ? priestKey : (e.state === "engage" ? knightKey : guardKey);
    if (useKey) {
      layer.appendChild(spriteImage(useKey, e.x, e.y, sz, op));
    } else {
      const q = KNIGHT_RADIUS * (e.captain || e.paladin ? 2 : 1.5);
      layer.appendChild(el("rect", {
        x: e.x - q / 2, y: e.y - q / 2, width: q, height: q,
        fill: e.priest ? "#201d2a" : e.crossbow ? "#22251c" : e.mender ? "#1a261e" : "#2a2620",
        stroke: e.priest ? "#ffe8a0" : e.crossbow ? "#9fb0c0" : e.banner ? "#e0c060"
          : e.mender ? "#9dffb6" : e.paladin ? "#dfe8f0" : e.marshal ? "#d8b070" : "#cfd2c0",
        "stroke-width": 2, opacity: op,
      }));
    }
    // A rallied knight (within a bearer's aura) carries a faint warm glow.
    if (e.rallied) {
      layer.appendChild(el("circle", {
        cx: e.x, cy: e.y, r: KNIGHT_RADIUS + 4, fill: "none",
        stroke: "#e0c060", "stroke-width": 1.4, opacity: 0.35 * op,
      }));
    }
    // A captain reads at a glance: a steel-bright ring.
    if (e.captain) {
      layer.appendChild(el("circle", {
        cx: e.x, cy: e.y, r: KNIGHT_RADIUS + 6, fill: "none",
        stroke: "#dfe4d0", "stroke-width": 2, opacity: 0.55 * op,
      }));
    }
    // A crossbowman reads slate-cold, with a loaded tick that brightens as it readies
    // its next bolt — the telegraph to break sight or sidestep the volley.
    if (e.crossbow) {
      const ready = clamp(1 - (e.shootCd ?? 0) / CROSSBOW_SHOOT_CD, 0, 1);
      const tickFx: Record<string, string> = ready >= 1 && !LOW_FX ? { filter: "url(#glow)" } : {};
      layer.appendChild(el("circle", {
        cx: e.x, cy: e.y, r: KNIGHT_RADIUS + 6, fill: "none",
        stroke: "#9fb0c0", "stroke-width": 1.6, opacity: 0.5 * op,
      }));
      layer.appendChild(el("circle", {
        cx: e.x, cy: e.y - KNIGHT_RADIUS - 9, r: 2 + 1.5 * ready,
        fill: ready >= 1 ? "#fff6d8" : "#7f8a96", opacity: (0.4 + 0.6 * ready) * op, ...tickFx,
      }));
    }
    // A standard-bearer reads by its raised banner and a faint rally field, so the
    // buffed ground — and the target to fell first — is legible.
    if (e.banner) {
      layer.appendChild(el("circle", {
        cx: e.x, cy: e.y, r: BANNER_RADIUS, fill: "none",
        stroke: "#e0c060", "stroke-width": 1, "stroke-dasharray": "5 9", opacity: 0.22 * op,
      }));
      layer.appendChild(el("line", {
        x1: e.x, y1: e.y - KNIGHT_RADIUS - 2, x2: e.x, y2: e.y - KNIGHT_RADIUS - 22,
        stroke: "#cfd2c0", "stroke-width": 1.6, opacity: 0.85 * op,
      }));
      layer.appendChild(el("path", {
        d: `M ${e.x} ${e.y - KNIGHT_RADIUS - 22} L ${e.x + 12} ${e.y - KNIGHT_RADIUS - 18} L ${e.x} ${e.y - KNIGHT_RADIUS - 14} Z`,
        fill: "#e0c060", opacity: 0.9 * op,
      }));
    }
    // A mender reads pale-green, with a mend-beam to the knight it is healing — the
    // read to fell the chaplain (or its mark) and stop the heal.
    if (e.mender) {
      layer.appendChild(el("circle", {
        cx: e.x, cy: e.y, r: KNIGHT_RADIUS + 6, fill: "none",
        stroke: "#9dffb6", "stroke-width": 1.6, opacity: 0.5 * op,
      }));
      if (e.mending && e.mendX != null && e.mendY != null) {
        const beamFx: Record<string, string> = LOW_FX ? {} : { filter: "url(#bloom)" };
        layer.appendChild(el("line", {
          x1: e.x, y1: e.y, x2: e.mendX, y2: e.mendY,
          stroke: "#aeffce", "stroke-width": 2, "stroke-linecap": "round", opacity: 0.6 * op, ...beamFx,
        }));
      }
    }
    // A paladin reads as a wall: a thick steel-bright double ring (its plate).
    if (e.paladin) {
      layer.appendChild(el("circle", {
        cx: e.x, cy: e.y, r: KNIGHT_RADIUS + 5, fill: "none",
        stroke: "#dfe8f0", "stroke-width": 3, opacity: 0.6 * op,
      }));
      layer.appendChild(el("circle", {
        cx: e.x, cy: e.y, r: KNIGHT_RADIUS + 9, fill: "none",
        stroke: "#aebccc", "stroke-width": 1.2, opacity: 0.4 * op,
      }));
    }
    // A marshal reads by a forward lance-tick, and flares a motion streak mid-charge.
    if (e.marshal) {
      const charging = (e.chargeMs ?? 0) > 0;
      const hx = e.chargeDx ?? (e.vx ? e.vx / (Math.hypot(e.vx, e.vy) || 1) : 0);
      const hy = e.chargeDy ?? (e.vy ? e.vy / (Math.hypot(e.vx, e.vy) || 1) : 0);
      layer.appendChild(el("circle", {
        cx: e.x, cy: e.y, r: KNIGHT_RADIUS + 6, fill: "none",
        stroke: "#d8b070", "stroke-width": charging ? 2.6 : 1.4, opacity: (charging ? 0.85 : 0.45) * op,
      }));
      if (charging) {
        const fx: Record<string, string> = LOW_FX ? {} : { filter: "url(#glow)" };
        layer.appendChild(el("line", {
          x1: e.x - hx * 22, y1: e.y - hy * 22, x2: e.x + hx * 18, y2: e.y + hy * 18,
          stroke: "#ffe3a8", "stroke-width": 3, "stroke-linecap": "round", opacity: 0.8 * op, ...fx,
        }));
      }
    }
    // A priest reads by its holy charge: an aura that fills toward a smite and
    // flares bright gold when fully charged — the telegraph to rush it or feint.
    if (e.priest) {
      const mana = e.mana ?? 0;
      const charged = mana >= 1;
      const bloom: Record<string, string> = charged && !LOW_FX ? { filter: "url(#bloom)" } : {};
      layer.appendChild(el("circle", {
        cx: e.x, cy: e.y, r: KNIGHT_RADIUS + 7, fill: "none", stroke: "#ffe8a0",
        "stroke-width": charged ? 2.8 : 1.5, opacity: (charged ? 0.9 : 0.28 + 0.5 * mana) * op, ...bloom,
      }));
      if (charged) {
        const pulse = 1 + 0.18 * Math.sin(s.elapsed / 90);
        layer.appendChild(el("circle", {
          cx: e.x, cy: e.y, r: (KNIGHT_RADIUS + 11) * pulse, fill: "none",
          stroke: "#fffbe6", "stroke-width": 1.6, opacity: 0.7 * op,
          filter: LOW_FX ? "url(#glow)" : "url(#bloom)",
        }));
      }
      // The smite beam — a holy line building from priest to its locked skeleton, a
      // bead racing down it. This is the read: step onto the line to break it.
      if (e.smiteUntil != null && e.smiteTarget && !e.smiteTarget.dead) {
        const v = e.smiteTarget;
        const prog = clamp(1 - (e.smiteUntil - s.elapsed) / PRIEST_SMITE_WINDUP_MS, 0, 1);
        const beamFx: Record<string, string> = LOW_FX ? {} : { filter: "url(#bloom)" };
        layer.appendChild(el("line", {
          x1: e.x, y1: e.y, x2: v.x, y2: v.y,
          stroke: "#fffbe6", "stroke-width": 1 + 4 * prog,
          "stroke-linecap": "round", opacity: (0.25 + 0.6 * prog) * op, ...beamFx,
        }));
        layer.appendChild(el("circle", {
          cx: e.x + (v.x - e.x) * prog, cy: e.y + (v.y - e.y) * prog,
          r: 3 + 3 * prog, fill: "#fffbe6", opacity: 0.9 * op, ...beamFx,
        }));
      }
    }
    if (flash > 0) {
      const grow = 1 - flash;
      const fx: Record<string, string> = LOW_FX ? {} : { filter: "url(#bloom)" };
      layer.appendChild(el("circle", {
        cx: e.x, cy: e.y, r: KNIGHT_RADIUS * (0.9 + 0.5 * grow),
        fill: "#9dffb6", opacity: 0.7 * flash, ...fx,
      }));
    }
    if (e.state === "engage" && e.hp < e.maxHp) {
      const bw = 30, frac = Math.max(0, e.hp / e.maxHp);
      const by = e.y - KNIGHT_RADIUS - 11;
      layer.appendChild(el("rect", { x: e.x - bw / 2, y: by, width: bw, height: 3, fill: "#2a2410", opacity: 0.85 }));
      layer.appendChild(el("rect", { x: e.x - bw / 2, y: by, width: bw * frac, height: 3, fill: "#dfe4d0", opacity: 0.95 }));
    }
  }

  // Minions — the horde. Small bone figures, drawn over the watch they swarm.
  const baseSkeleton = sprites.has("skeleton") ? "skeleton" : null;
  const frenzied = s.elapsed < s.hero.frenzyUntil; // a gathered death-mote alights the horde
  for (const m of s.minions) {
    if (m.dead) continue;
    // The skeleton's raising-rite sets its art, size and bone/aura hue, so the four
    // kinds — footsoldier, brute, wight, revenant — read apart at a glance. Its own
    // sprite is used when shipped; otherwise it falls back to the base skeleton. A
    // champion (overcharged raise) stands markedly larger.
    const def = raiseTypeById(m.variant);
    const skKey = sprites.has(def.sprite) ? def.sprite : baseSkeleton;
    const flash = m.hit > s.elapsed ? Math.max(0, (m.hit - s.elapsed) / HIT_FLASH_MS) : 0;
    const sz = def.size * (m.champion ? CHAMPION_SIZE_MUL : 1) * (1 + flash * 0.18);
    // A frenzied horde wears a hot outer ring so the buff window is legible.
    if (frenzied) {
      layer.appendChild(el("circle", {
        cx: m.x, cy: m.y, r: sz * 0.5, fill: "none", stroke: "#ff5a3c",
        "stroke-width": 2, opacity: 0.6, filter: LOW_FX ? "url(#glow)" : "url(#bloom)",
      }));
    }
    // A champion reads at a glance: a bold gold ward-ring over its kind's aura.
    if (m.champion) {
      layer.appendChild(el("circle", {
        cx: m.x, cy: m.y, r: sz * 0.46, fill: "none", stroke: "#ffd36a",
        "stroke-width": 2.4, opacity: 0.85, filter: LOW_FX ? "url(#glow)" : "url(#bloom)",
      }));
    }
    // A signature aura in the rite's hue rings every skeleton it raised.
    if (def.id !== "grave") {
      layer.appendChild(el("circle", {
        cx: m.x, cy: m.y, r: sz * 0.42, fill: "none", stroke: def.ring,
        "stroke-width": 1.4, opacity: 0.5, filter: LOW_FX ? "url(#glow)" : "url(#bloom)",
      }));
    }
    if (skKey) {
      layer.appendChild(spriteImage(skKey, m.x, m.y, sz, 1));
    } else {
      // Procedural skeleton: a small pale lozenge tinted to its bone hue.
      layer.appendChild(el("circle", { cx: m.x, cy: m.y, r: MINION_RADIUS + 3, fill: "url(#haloRise)", opacity: 0.4 }));
      layer.appendChild(el("circle", {
        cx: m.x, cy: m.y, r: MINION_RADIUS, fill: def.bone,
        stroke: def.ring, "stroke-width": 1.5, opacity: 0.95,
      }));
    }
    if (flash > 0) {
      const fx: Record<string, string> = LOW_FX ? {} : { filter: "url(#bloom)" };
      layer.appendChild(el("circle", {
        cx: m.x, cy: m.y, r: MINION_RADIUS * 1.2, fill: "#ff6b6b", opacity: 0.6 * flash, ...fx,
      }));
    }
    if (m.hp < m.maxHp) {
      const bw = 22, frac = Math.max(0, m.hp / m.maxHp);
      const by = m.y - MINION_RADIUS - 8;
      layer.appendChild(el("rect", { x: m.x - bw / 2, y: by, width: bw, height: 2.4, fill: "#1c2410", opacity: 0.8 }));
      layer.appendChild(el("rect", { x: m.x - bw / 2, y: by, width: bw * frac, height: 2.4, fill: "#7affb0", opacity: 0.95 }));
    }
  }

  // The raising-pentagram — the only procedural sigil. It scales and brightens as
  // it inscribes (charge), turns slowly, and flares brighter once it is armed to
  // raise (charge ≥ PENTA_RAISE_AT). It wears the equipped rite's hues, so the
  // sigil and the dead it calls up read as one craft. Drawn under the necromancer.
  const h = s.hero;
  if (h.charge > 0.02) {
    const r = PENTA_RADIUS * (0.72 + 0.28 * h.charge);
    const op = 0.2 + 0.6 * h.charge;
    const armed = h.charge >= PENTA_RAISE_AT;
    const ring = s.rite.ring, star = s.rite.star;
    layer.appendChild(el("circle", { cx: h.x, cy: h.y, r, fill: "url(#necro)", opacity: op * 0.6 }));
    layer.appendChild(el("circle", {
      cx: h.x, cy: h.y, r, fill: "none", stroke: ring, "stroke-width": 1.6,
      opacity: op, filter: LOW_FX ? "url(#glow)" : "url(#bloom)",
    }));
    layer.appendChild(el("path", {
      d: pentagramPath(h.x, h.y, r * 0.92, h.angle),
      fill: "none", stroke: armed ? star : ring,
      "stroke-width": 2.4, "stroke-linejoin": "round",
      opacity: op, filter: "url(#glow)",
    }));
    layer.appendChild(el("circle", {
      cx: h.x, cy: h.y, r: r * 0.92, fill: "none", stroke: ring,
      "stroke-width": 1, opacity: op * 0.6,
    }));
    // Overcharge — a held stand past a full inscription. A second gold star grows and
    // a halo swells as the overcharge banks, telegraphing the empowered (champion)
    // raise that is one pulse away. Pure procedural flourish over the sigil.
    if (h.overcharge > 0.02) {
      const oc = h.overcharge;
      layer.appendChild(el("circle", {
        cx: h.x, cy: h.y, r: r * (1.05 + 0.18 * oc), fill: "none", stroke: "#ffd36a",
        "stroke-width": 1 + 2.5 * oc, opacity: 0.5 * oc, filter: LOW_FX ? "url(#glow)" : "url(#bloom)",
      }));
      layer.appendChild(el("path", {
        d: pentagramPath(h.x, h.y, r * 0.92, -h.angle * 1.3),
        fill: "none", stroke: "#fff0b0", "stroke-width": 1.6 + 1.4 * oc, "stroke-linejoin": "round",
        opacity: 0.65 * oc, filter: "url(#glow)",
      }));
    }
  }

  // Terror — the kill-streak spreads as a cold grave-fire aura around the
  // necromancer, scaling with the meter so a pressed rout visibly rages.
  if (s.fervor > 0) {
    const fp = 1 + 0.1 * Math.sin(s.elapsed / 110);
    layer.appendChild(el("circle", {
      cx: h.x, cy: h.y, r: (HERO_RADIUS + 8 + 14 * s.fervor) * fp, fill: "none",
      stroke: "#3cff8a", "stroke-width": 1.5 + 2 * s.fervor, opacity: 0.25 + 0.5 * s.fervor,
      filter: LOW_FX ? "url(#glow)" : "url(#bloom)",
    }));
  }

  // The Muster — the horn's cry races outward from the necromancer: the watch
  // has heard, and the mustered cohort is already marching.
  if (s.tollFlash > s.elapsed) {
    const prog = 1 - (s.tollFlash - s.elapsed) / TOLL_FLASH_MS;
    layer.appendChild(el("circle", {
      cx: h.x, cy: h.y, r: 60 + 640 * prog, fill: "none",
      stroke: "#c9a86a", "stroke-width": 3 * (1 - prog) + 0.5, opacity: 0.55 * (1 - prog),
    }));
    layer.appendChild(el("circle", {
      cx: h.x, cy: h.y, r: 30 + 640 * prog * 0.8, fill: "none",
      stroke: "#f0e0b8", "stroke-width": 1.5, opacity: 0.35 * (1 - prog),
    }));
  }

  // The necromancer, drawn last over everything with a necrotic aura.
  layer.appendChild(el("circle", { cx: h.x, cy: h.y, r: 30, fill: "url(#haloRise)", opacity: 0.85 }));
  layer.appendChild(el("circle", { cx: h.x, cy: h.y, r: 22, fill: "url(#necro)", opacity: 0.5 }));
  if (sprites.has("necromancer")) {
    layer.appendChild(spriteImage("necromancer", h.x, h.y, 46, 1));
  } else {
    layer.appendChild(el("circle", {
      cx: h.x, cy: h.y, r: HERO_RADIUS, fill: "#1a2420",
      stroke: "#9dffb6", "stroke-width": 2.5, filter: LOW_FX ? "url(#glow)" : "url(#bloom)",
    }));
    layer.appendChild(el("circle", {
      cx: h.x, cy: h.y, r: HERO_RADIUS * 0.5, fill: "#9dffb6", opacity: 0.9,
    }));
  }
  if (h.hurt > 0) {
    layer.appendChild(el("circle", {
      cx: h.x, cy: h.y, r: HERO_RADIUS + 6, fill: "none",
      stroke: "#ff6b6b", "stroke-width": 2.5, opacity: 0.8,
    }));
  }
}

// ---------- Legacy (cross-run record, in its own key) ----------

interface NecroLegacy {
  runs: number;          // marches ended
  overruns: number;      // villages overrun (clears)
  best: Record<string, number>; // fastest overrun per village id, ms
  housesRazed: number;   // lifetime houses razed across all marches
  totemsRaised: number;  // lifetime houses that rose into bone-totems
  relics: number;        // the unlock currency, banked from marches
  unlocked: string[];    // raising-rite ids the carrier owns (always includes "grave")
  equipped: string;      // the rite id currently equipped
  perksUnlocked: string[]; // perk ids the carrier owns (always includes "none")
  perkEquipped: string;    // the perk id currently equipped
}

function emptyNecroLegacy(): NecroLegacy {
  return {
    runs: 0, overruns: 0, best: {}, housesRazed: 0, totemsRaised: 0,
    relics: 0, unlocked: ["grave"], equipped: "grave",
    perksUnlocked: ["none"], perkEquipped: "none",
  };
}

function loadNecroLegacy(): NecroLegacy {
  try {
    const raw = localStorage.getItem(NECRO_LEGACY_KEY);
    if (!raw) return emptyNecroLegacy();
    const l = JSON.parse(raw) as Partial<NecroLegacy>;
    // The rite fields default in for saves from before they existed (no key bump):
    // "grave" is always owned, and an unknown/unowned equip falls back to it.
    const owned = new Set(l.unlocked && l.unlocked.length ? l.unlocked : ["grave"]);
    owned.add("grave");
    const equipped = l.equipped && owned.has(l.equipped) ? l.equipped : "grave";
    // Perk fields default in the same way for saves from before they existed (no key
    // bump): "none" is always owned, and an unknown/unowned equip falls back to it.
    const perksOwned = new Set(l.perksUnlocked && l.perksUnlocked.length ? l.perksUnlocked : ["none"]);
    perksOwned.add("none");
    const perkEquipped = l.perkEquipped && perksOwned.has(l.perkEquipped) ? l.perkEquipped : "none";
    return {
      runs: l.runs || 0,
      overruns: l.overruns || 0,
      best: l.best || {},
      housesRazed: l.housesRazed || 0,
      totemsRaised: l.totemsRaised || 0,
      relics: l.relics || 0,
      unlocked: [...owned],
      equipped,
      perksUnlocked: [...perksOwned],
      perkEquipped,
    };
  } catch { return emptyNecroLegacy(); }
}

function saveNecroLegacy(l: NecroLegacy): void {
  try { localStorage.setItem(NECRO_LEGACY_KEY, JSON.stringify(l)); } catch { /* ignore */ }
}

// Fold an overrun into the legacy — write-once at the win transition. Best time
// never worsens; relics (the unlock currency) bank here.
function recordOverrun(level: LevelDef, ms: number, razed = 0, totems = 0, relics = 0): NecroLegacy {
  const l = loadNecroLegacy();
  l.runs++; l.overruns++;
  l.housesRazed += razed;
  l.totemsRaised += totems;
  l.relics += Math.max(0, relics);
  if (!l.best[level.id] || ms < l.best[level.id]) l.best[level.id] = ms;
  saveNecroLegacy(l);
  return l;
}

// Fold a fall into the legacy — write-once at the lose transition. A broken march
// still banks the relics of the knights it felled, so progress never fully stalls.
function recordFall(razed = 0, totems = 0, relics = 0): NecroLegacy {
  const l = loadNecroLegacy();
  l.runs++;
  l.housesRazed += razed;
  l.totemsRaised += totems;
  l.relics += Math.max(0, relics);
  saveNecroLegacy(l);
  return l;
}

// Buy a raising-rite if it is unowned and affordable: deduct its relics and add it
// to the carrier's roster. A no-op (legacy unchanged) otherwise.
function unlockRite(id: string): NecroLegacy {
  const l = loadNecroLegacy();
  const t = raiseTypeById(id);
  if (t.id !== id || l.unlocked.includes(id) || l.relics < t.cost) return l;
  l.relics -= t.cost;
  l.unlocked.push(id);
  saveNecroLegacy(l);
  return l;
}

// Equip a raising-rite the carrier owns. A no-op for an unowned id.
function equipRite(id: string): NecroLegacy {
  const l = loadNecroLegacy();
  if (!l.unlocked.includes(id)) return l;
  l.equipped = id;
  saveNecroLegacy(l);
  return l;
}

// Buy a perk if it is unowned and affordable: deduct its relics and add it to the
// carrier's roster. A no-op (legacy unchanged) otherwise. Mirror of unlockRite.
function unlockPerk(id: string): NecroLegacy {
  const l = loadNecroLegacy();
  const p = perkById(id);
  if (p.id !== id || l.perksUnlocked.includes(id) || l.relics < p.cost) return l;
  l.relics -= p.cost;
  l.perksUnlocked.push(id);
  saveNecroLegacy(l);
  return l;
}

// Equip a perk the carrier owns. A no-op for an unowned id. Mirror of equipRite.
function equipPerk(id: string): NecroLegacy {
  const l = loadNecroLegacy();
  if (!l.perksUnlocked.includes(id)) return l;
  l.perkEquipped = id;
  saveNecroLegacy(l);
  return l;
}

// ---------- Game shell ----------

function byId(id: string): HTMLElement {
  const e = document.getElementById(id);
  if (!e) throw new Error(`missing element #${id}`);
  return e;
}

function fmtTime(ms: number): string {
  return (ms / 1000).toFixed(1) + "s";
}

// Haptics — a phone-only murmur of impact, in the sound layer's ethos: the frame
// loop diffs observable sim state and buzzes, so the pure sim never touches it
// (and a device without a vibrator silently ignores it).
function buzz(pattern: number | number[]): void {
  if (navigator.vibrate) navigator.vibrate(pattern);
}

function start(): void {
  const svg = byId("city") as unknown as SVGSVGElement;
  const overlay = byId("overlay");
  const ovTitle = byId("ov-title");
  const ovBody = byId("ov-body");
  const ovBtn = byId("ov-btn") as HTMLButtonElement;
  const ovBtn2 = byId("ov-btn2") as HTMLButtonElement;
  const hpFill = byId("hp");
  const foesEl = byId("foes");
  const soulsEl = byId("souls");
  const cityEl = byId("cityname");
  const toastEl = byId("toast");
  const stickEl = byId("stick");
  const stickKnob = byId("stick-knob");
  const mmEl = byId("minimap") as unknown as SVGSVGElement;
  const headerEl = document.querySelector("header") as HTMLElement | null;

  const layer = scaffold(svg);
  let s: NecroState | null = null;

  // ----- Camera: follows the necromancer; pinch / wheel zoom. -----
  const cam = { x: 0, y: 0, k: 1 };
  let minK = 0.4, maxK = 2.4;
  function applyCam(): void {
    layer.setAttribute("transform", `translate(${cam.x} ${cam.y}) scale(${cam.k})`);
  }
  function clampCam(): void {
    const vw = svg.clientWidth, vh = svg.clientHeight;
    const aw = s ? s.w : W, ah = s ? s.h : H;
    cam.k = Math.min(maxK, Math.max(minK, cam.k));
    const mw = aw * cam.k, mh = ah * cam.k;
    cam.x = mw <= vw ? (vw - mw) / 2 : Math.min(0, Math.max(vw - mw, cam.x));
    cam.y = mh <= vh ? (vh - mh) / 2 : Math.min(0, Math.max(vh - mh, cam.y));
  }
  function setupZoom(): void {
    const vw = svg.clientWidth, vh = svg.clientHeight, m = Math.min(vw, vh);
    const aw = s ? s.w : W;
    minK = m / aw;
    maxK = Math.max(1.6, m / 320);
    cam.k = Math.min(maxK, Math.max(minK, m / 640));
  }
  function centerCam(wx: number, wy: number): void {
    const vw = svg.clientWidth, vh = svg.clientHeight;
    cam.x = vw / 2 - wx * cam.k;
    cam.y = vh / 2 - wy * cam.k;
    clampCam();
    applyCam();
  }

  // ----- Input: a floating joystick (touch) + WASD/arrows (desktop). -----
  const STICK_MAX = 60;  // px from ring centre to full deflection
  // A resting thumb trembles a few px; without slack that tremor creeps the
  // necromancer and breaks the stand-still raising rite the march hangs on.
  const STICK_DEAD = 8;
  const move: Move = { x: 0, y: 0 };
  const keys = new Set<string>();
  const pointers = new Map<number, { x: number; y: number }>();
  let stick: { id: number; ox: number; oy: number } | null = null;
  let pinch: { d: number; k: number } | null = null;

  function placeStick(sx: number, sy: number): void {
    stickEl.style.left = sx + "px";
    stickEl.style.top = sy + "px";
  }
  function showStick(sx: number, sy: number): void {
    placeStick(sx, sy);
    stickEl.style.display = "block";
    stickKnob.style.transform = "translate(-50%, -50%)";
  }
  function moveKnob(dx: number, dy: number): void {
    const mag = Math.hypot(dx, dy);
    const r = mag ? Math.min(STICK_MAX, mag) / mag : 0;
    stickKnob.style.transform = `translate(calc(-50% + ${dx * r}px), calc(-50% + ${dy * r}px))`;
  }
  function hideStick(): void { stickEl.style.display = "none"; }

  svg.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    svg.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      stick = { id: e.pointerId, ox: e.clientX, oy: e.clientY };
      move.x = 0; move.y = 0;
      showStick(e.clientX, e.clientY);
    } else {
      stick = null;
      hideStick();
      if (pointers.size === 2) {
        const [p1, p2] = [...pointers.values()];
        pinch = { d: Math.hypot(p1.x - p2.x, p1.y - p2.y) || 1, k: cam.k };
      }
    }
  });
  svg.addEventListener("pointermove", (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    if (pointers.size === 1 && stick && stick.id === e.pointerId) {
      let dx = e.clientX - stick.ox, dy = e.clientY - stick.oy;
      const over = Math.hypot(dx, dy);
      if (over > STICK_MAX) {
        // Follow the finger: past the rim the ring is dragged along, so pulling
        // the other way answers at once instead of only after the finger has
        // re-crossed the whole overshoot.
        const pull = (over - STICK_MAX) / over;
        stick.ox += dx * pull; stick.oy += dy * pull;
        placeStick(stick.ox, stick.oy);
        dx = e.clientX - stick.ox; dy = e.clientY - stick.oy;
      }
      const mag = Math.hypot(dx, dy);
      // Dead zone, then re-scale so full speed still sits at the rim.
      const r = mag > STICK_DEAD ? Math.min(1, (mag - STICK_DEAD) / (STICK_MAX - STICK_DEAD)) : 0;
      move.x = mag ? (dx / mag) * r : 0;
      move.y = mag ? (dy / mag) * r : 0;
      moveKnob(dx, dy);
    }
    p.x = e.clientX; p.y = e.clientY;
    if (pointers.size === 2 && pinch) {
      const [p1, p2] = [...pointers.values()];
      const d = Math.hypot(p1.x - p2.x, p1.y - p2.y) || 1;
      cam.k = Math.min(maxK, Math.max(minK, pinch.k * (d / pinch.d)));
      if (s) centerCam(s.hero.x, s.hero.y); else { clampCam(); applyCam(); }
    }
  });
  function endPointer(e: PointerEvent): void {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (stick && stick.id === e.pointerId) {
      stick = null; move.x = 0; move.y = 0; hideStick();
    }
  }
  svg.addEventListener("pointerup", endPointer);
  svg.addEventListener("pointercancel", endPointer);
  svg.addEventListener("wheel", (e) => {
    e.preventDefault();
    cam.k = Math.min(maxK, Math.max(minK, cam.k * Math.exp(-e.deltaY * 0.0015)));
    if (s) centerCam(s.hero.x, s.hero.y); else { clampCam(); applyCam(); }
  }, { passive: false });

  const MOVE_KEYS = ["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright"];
  window.addEventListener("keydown", (e) => {
    const k = e.key.toLowerCase();
    if (MOVE_KEYS.includes(k)) { keys.add(k); e.preventDefault(); }
  });
  window.addEventListener("keyup", (e) => { keys.delete(e.key.toLowerCase()); });
  window.addEventListener("blur", () => {
    // Drop every live input, not just the keyboard: a pointer capture lost to
    // the blur would otherwise leave the joystick vector stuck and the hero
    // walking on their own when focus returns.
    keys.clear();
    pointers.clear(); pinch = null;
    stick = null; move.x = 0; move.y = 0; hideStick();
  });
  window.addEventListener("resize", () => {
    setupZoom();
    if (s) centerCam(s.hero.x, s.hero.y); else { clampCam(); applyCam(); }
  });

  // ----- Repaint -----
  let pendingFrame = false;
  function repaint(): void {
    if (pendingFrame) return;
    pendingFrame = true;
    requestAnimationFrame(() => { pendingFrame = false; if (s) render(s, layer); });
  }
  loadSprites(repaint);

  const ARROWS = ["→", "↘", "↓", "↙", "←", "↖", "↑", "↗"];
  function hud(): void {
    if (!s) return;
    hpFill.style.width = Math.max(0, (s.hero.hp / s.hero.maxHp) * 100) + "%";
    cityEl.textContent = s.level.name;
    // The core risk/reward verb gets a readable state: a banked overcharge means
    // the next raise is empowered (a champion), and a frenzy window is ticking.
    let standing = `${s.souls} souls · ${aliveMinions(s)} risen`;
    if (s.hero.overcharge >= 1) standing += " · ◈ empowered";
    else if (s.hero.overcharge > 0) standing += ` · ◈ ${Math.round(s.hero.overcharge * 100)}%`;
    if (s.elapsed < s.hero.frenzyUntil) standing += ` · frenzy ${Math.ceil((s.hero.frenzyUntil - s.elapsed) / 1000)}s`;
    soulsEl.textContent = standing;
    const alive = aliveKnights(s);
    let foes = alive > 0 ? `Overrun ${alive} / ${s.total} knights` : `Village overrun`;
    if (alive > 0 && alive <= 3) {
      let best: Knight | null = null, bd = Infinity;
      for (const e of s.knights) {
        if (e.dead) continue;
        const d = (e.x - s.hero.x) ** 2 + (e.y - s.hero.y) ** 2;
        if (d < bd) { bd = d; best = e; }
      }
      if (best) {
        const ang = Math.atan2(best.y - s.hero.y, best.x - s.hero.x);
        foes += ` ${ARROWS[(((Math.round(ang / (Math.PI / 4))) % 8) + 8) % 8]}`;
      }
    }
    // The rival's echo paces the same readout: their kill count as of this very
    // moment of their run (✓ they overran / ✝ they fell, once their clock is out).
    if (s.rival) {
      const rk = rivalKillsAt(s.rival, s.elapsed);
      const done = s.elapsed >= s.rival.ms ? (s.rival.result === "won" ? " ✓" : " ✝") : "";
      foes += ` · ⚔ ${s.rival.name} ${rk}${done}`;
    }
    // The heartbeat: the horn's countdown and the terror's spread.
    const beat = marchReadout(s);
    if (beat) foes += ` · ${beat}`;
    foesEl.textContent = foes;
  }

  // A glanceable corner overview of the whole arena.
  const MM_MAX = 96;
  let mmTick = 0;
  function minimap(): void {
    if (!s || s.phase !== "march") { mmEl.style.display = "none"; return; }
    if (mmTick++ % 5 !== 0) return;
    const scale = Math.min(MM_MAX / s.w, MM_MAX / s.h);
    const mw = s.w * scale, mh = s.h * scale;
    mmEl.style.display = "block";
    mmEl.style.top = `${(headerEl ? headerEl.offsetHeight : 50) + 6}px`;
    mmEl.style.width = `${mw.toFixed(1)}px`;
    mmEl.style.height = `${mh.toFixed(1)}px`;
    mmEl.setAttribute("viewBox", `0 0 ${mw.toFixed(1)} ${mh.toFixed(1)}`);
    mmEl.innerHTML = "";
    mmEl.appendChild(el("rect", { x: 0, y: 0, width: mw, height: mh, fill: "#06120a", opacity: 0.5 }));
    // Razed houses — your progress (risen totems brighter).
    for (const n of s.scenery) {
      if (n.kind !== "house" || !n.desecrated) continue;
      mmEl.appendChild(el("circle", {
        cx: n.x * scale, cy: n.y * scale, r: n.risen ? 1.7 : 1.1,
        fill: n.risen ? "#d8ffe6" : "#7affb0", opacity: 0.9,
      }));
    }
    // The horde (champions read larger and gold).
    for (const m of s.minions) {
      if (m.dead) continue;
      mmEl.appendChild(el("circle", {
        cx: m.x * scale, cy: m.y * scale, r: m.champion ? 1.7 : 1.0,
        fill: m.champion ? "#ffd36a" : "#e8efd8", opacity: 0.9,
      }));
    }
    // The watch that remains — the map's whole point (captains/paladins steel,
    // priests gold, crossbowmen slate, bearers amber, menders green, marshals tan —
    // so you can pick which threat to rush).
    for (const e of s.knights) {
      if (e.dead) continue;
      mmEl.appendChild(el("circle", {
        cx: e.x * scale, cy: e.y * scale,
        r: e.captain || e.paladin ? 1.9 : e.banner || e.marshal ? 1.7 : e.priest || e.mender ? 1.6 : e.crossbow ? 1.5 : 1.3,
        fill: e.priest ? "#ffe8a0" : e.banner ? "#e0c060" : e.crossbow ? "#9fb0c0"
          : e.mender ? "#9dffb6" : e.paladin ? "#dfe8f0" : e.marshal ? "#d8b070" : "#cfd2c0",
        opacity: 0.95,
      }));
    }
    const vw = svg.clientWidth, vh = svg.clientHeight;
    mmEl.appendChild(el("rect", {
      x: (-cam.x / cam.k) * scale, y: (-cam.y / cam.k) * scale,
      width: (vw / cam.k) * scale, height: (vh / cam.k) * scale,
      fill: "none", stroke: "#9dffb6", "stroke-width": 0.6, opacity: 0.5,
    }));
    // The necromancer, last so it sits on top.
    mmEl.appendChild(el("circle", {
      cx: s.hero.x * scale, cy: s.hero.y * scale, r: 2.3,
      fill: "#d8ffe6", stroke: "#3cff8a", "stroke-width": 0.8,
    }));
  }

  // ----- Overlays -----
  function showOverlay(
    title: string, body: string,
    btnText: string, onBtn: () => void,
    btn2Text?: string, onBtn2?: () => void,
  ): void {
    ovTitle.textContent = title;
    ovBody.innerHTML = body;
    ovBtn.textContent = btnText;
    ovBtn.style.display = "";
    ovBtn.onclick = onBtn;
    if (btn2Text && onBtn2) {
      ovBtn2.textContent = btn2Text;
      ovBtn2.style.display = "";
      ovBtn2.onclick = onBtn2;
    } else {
      ovBtn2.style.display = "none";
    }
    overlay.classList.remove("hidden");
  }
  function hideOverlay(): void { overlay.classList.add("hidden"); }

  const TOAST_MS = 3200;
  function showToast(text: string): void {
    toastEl.textContent = text;
    toastEl.classList.add("show");
    window.setTimeout(() => toastEl.classList.remove("show"), TOAST_MS);
  }

  // ----- The march loop -----
  let lastFrame = 0;
  let running = false;
  let introHold = false;
  let introHoldTimer: ReturnType<typeof setTimeout> | undefined;
  function marchFrame(now: number): void {
    if (!running || !s) return;
    if (!lastFrame) lastFrame = now;
    let dt = now - lastFrame; lastFrame = now;
    if (dt > 100) dt = 100;

    if (introHold && (move.x || move.y || keys.size > 0)) {
      introHold = false;
      clearTimeout(introHoldTimer);
      toastEl.classList.remove("show");
    }

    if (!introHold && s.phase === "march") {
      if (!stick) {
        let mx = 0, my = 0;
        if (keys.has("a") || keys.has("arrowleft")) mx -= 1;
        if (keys.has("d") || keys.has("arrowright")) mx += 1;
        if (keys.has("w") || keys.has("arrowup")) my -= 1;
        if (keys.has("s") || keys.has("arrowdown")) my += 1;
        const m = Math.hypot(mx, my);
        move.x = m ? mx / m : 0;
        move.y = m ? my / m : 0;
      }
      const kBefore = s.killTimes.length, hpBefore = s.hero.hp, tollsBefore = s.tolls;
      stepMarch(s, dt, move);
      // Haptics: a tick per felled knight, a heavier knock when the necromancer
      // is struck (the later call wins if both fire in one frame).
      if (s.killTimes.length > kBefore) buzz(15);
      if (s.hero.hp < hpBefore) buzz(40);
      // The village horn just sounded — a mustered cohort marches on you. Say so.
      if (s.tolls > tollsBefore) { buzz([20, 40, 20]); showToast("The village horn sounds — the watch musters and marches on you."); }
      centerCam(s.hero.x, s.hero.y);
    }

    render(s, layer);
    hud();
    minimap();

    if (s.phase === "won") { running = false; buzz([30, 60, 120]); onWin(); return; }
    if (s.phase === "lost") { running = false; buzz(200); onLost(); return; }
    requestAnimationFrame(marchFrame);
  }

  function startCity(level: LevelDef, duel: DuelRun | null = null): void {
    s = buildArena(level, duel ? duel.seed : undefined);
    if (duel) s.rival = duel; // the echo the HUD paces and the end screen judges
    loadCitySprites(level.id, repaint);
    hideOverlay();
    setupZoom();
    centerCam(s.hero.x, s.hero.y);
    hud();
    showToast("Overrun the village: defeat EVERY knight to win (watch the count, top-right). March onto a grave to RAISE skeletons — they cost souls and fight on their own, hunting the nearest knight. Felling a knight grants souls (and may drop a soul-wisp to gather). Raze the houses to heal your horde, and weave around the wells and altars. The knights fight back — keep your own life, top-left, or you fall.");
    introHold = true;
    clearTimeout(introHoldTimer);
    introHoldTimer = setTimeout(() => { introHold = false; }, TOAST_MS);
    running = true; lastFrame = 0;
    requestAnimationFrame(marchFrame);
  }

  // ---------- Rival duels: the shell side ----------
  // The pure codec/verdict live with the sim (the "Rival duels" section up top);
  // this is everything that touches the DOM — signature, share sheet, the
  // arriving-gauntlet intro, and the end-screen verdict panel.
  function duelName(): string {
    try {
      const saved = localStorage.getItem(NAME_KEY);
      if (saved) return sanitizeName(saved);
      const typed = prompt("Sign your challenge — the name your rival will see:", "") || "";
      const name = sanitizeName(typed);
      localStorage.setItem(NAME_KEY, name);
      return name;
    } catch { return "A rival"; }
  }

  // Fold the march just ended into a challenge record. The signature is left
  // blank here — the name prompt only fires if the necromancer actually shares.
  function myDuelRun(result: "won" | "lost", score: number): DuelRun {
    return {
      name: "", level: s!.level.id, seed: s!.seed, weapon: s!.rite.id,
      result, ms: Math.round(s!.elapsed), score: Math.round(score), kills: s!.killTimes.slice(),
    };
  }

  async function shareDuelLink(run: DuelRun): Promise<void> {
    const signed = { ...run, name: duelName() };
    const lvName = levelById(run.level)?.name ?? run.level;
    const url = `${gameUrl()}?duel=${encodeDuel(signed)}`;
    const text = run.result === "won"
      ? `⚔ I overran ${lvName} in ${fmtTime(run.ms)}. Same village, same watch — outpace my echo.`
      : `⚔ ${lvName} broke my march at ${run.kills.length} knights. Same village, same watch — outlast my echo.`;
    const nav = navigator as Navigator & { share?: (d: unknown) => Promise<void> };
    if (nav.share) {
      try { await nav.share({ title: "The Necromancer's March — a duel", text, url }); return; }
      catch (e) { if ((e as { name?: string }).name === "AbortError") return; }
    }
    try { await navigator.clipboard.writeText(url); showToast("Duel link copied — send it to your rival."); }
    catch { showToast(url); }
  }

  // The end-screen duel panel: a verdict when this run answered a gauntlet, and
  // always the button that turns the run just played into a fresh challenge.
  function duelPanelHtml(mine: DuelRun): string {
    const r = s ? s.rival : undefined;
    let verdictHtml = "";
    if (r) {
      const v = duelVerdict(mine, r);
      const line = v === "win" ? `<em>The duel is yours.</em> ${r.name}'s echo falls behind.`
        : v === "loss" ? `<em>${r.name} takes the duel.</em> Their echo held the better run.`
        : `<em>Dead even.</em> The duel stands unsettled.`;
      const sum = (who: string, d: { result: string; ms: number; kills: number[] }) =>
        `${who}: ${d.result === "won" ? `overran in ${fmtTime(d.ms)}` : `fell at ${d.kills.length} knights (${fmtTime(d.ms)})`}`;
      verdictHtml =
        `<div class="legacy"><div class="legacy-head">⚔ The duel</div>` +
        `<p class="city-line">${line}<br>${sum("You", mine)} · ${sum(r.name, r)}</p></div>`;
    }
    const label = r ? "⚔ Send the gauntlet back" : "⚔ Challenge a rival with this run";
    return verdictHtml +
      `<div class="start-share"><button class="start-act" data-duel="1">${label}</button></div>`;
  }

  // showOverlay rebuilds the body via innerHTML, so the button wires after it.
  function wireDuelShare(run: DuelRun): void {
    const b = ovBody.querySelector<HTMLButtonElement>("button[data-duel]");
    if (b) b.onclick = () => { void shareDuelLink(run); };
  }

  // A gauntlet arrives (?duel=<token> survived decoding): stage the challenge.
  // Declining falls through to the ordinary picker.
  function showDuelIntro(d: DuelRun): void {
    s = null; running = false;
    mmEl.style.display = "none";
    const lv = levelById(d.level)!; // decodeDuel already validated it
    const wpn = RAISE_TYPES.find((t) => t.id === d.weapon);
    const feat = d.result === "won"
      ? `overran it in <em>${fmtTime(d.ms)}</em>`
      : `were broken at <em>${d.kills.length}</em> knights`;
    const body =
      `<p class="lede">⚔ <em>${d.name}</em> throws down a gauntlet from <em>${lv.name}</em>: ` +
      `they ${feat}${wpn ? `, marching under ${wpn.name}` : ""}.</p>` +
      `<p class="lede">Answer it and the same village rises for you — the same houses, the same graves, ` +
      `the same watch at the same posts — while their echo paces you on the knight count. ` +
      `Beat their run and send the gauntlet back.</p>`;
    showOverlay(
      "A gauntlet thrown", body,
      "Answer on the same ground", () => startCity(lv, d),
      "Decline — choose a village", () => showPicker(),
    );
  }

  function onWin(): void {
    if (!s) return;
    const ms = s.elapsed;
    const razed = s.desecCount, total = s.housesTotal;
    const totems = s.scenery.filter((n) => n.risen).length;
    const sc = scoreRun(s);
    const relics = Math.max(1, Math.round(sc.total / RELIC_SCORE_DIV));
    const l = recordOverrun(s.level, ms, razed, totems, relics);
    const best = l.best[s.level.id];
    const razedLine = (razed >= total && total > 0
      ? `You razed every house — <em>${total}</em>. Nothing of the village stands.`
      : `You razed <em>${razed}</em> of ${total} houses.`)
      + (totems ? ` <em>${totems}</em> rose as bone-totems to fight beside the horde.` : "")
      + (s.reconsecrated ? ` The watch re-blessed <em>${s.reconsecrated}</em> back to standing.` : "");
    const row = (label: string, val: string) =>
      `<div><dt>${label}</dt><dd>${val}</dd></div>`;
    // The story beat for this overrun: the whole campaign done plays the
    // epilogue; otherwise, overrunning a village opens the road to the next
    // (and says so), threading the marches into one war.
    const idx = LEVELS.indexOf(s.level);
    const next = LEVELS[idx + 1];
    const allDone = LEVELS.every((lv) => l.best[lv.id]);
    const storyBeat = allDone
      ? `<p class="city-story story-end">${EPILOGUE}</p>`
      : next
        ? `<p class="city-story">The march goes on: <em>${next.name}</em>. ${next.epigraph}</p>`
        : "";
    const breakdown =
      storyBeat +
      `<div class="legacy"><div class="legacy-head">Score</div><dl>` +
      row("Host overrun", `${sc.base}`) +
      row("Speed", `${sc.speed}`) +
      row("Houses razed", `${sc.houses}`) +
      row("Survival", `${sc.survival}`) +
      (sc.untouched ? row("Untouched", `${sc.untouched}`) : "") +
      row("Village difficulty", `×${sc.mult}`) +
      row("<strong>Total</strong>", `<strong>${sc.total}</strong>`) +
      `</dl></div>`;
    const mine = myDuelRun("won", sc.total);
    showOverlay(
      "The village is overrun",
      `Every knight of <em>${s.level.name}</em> is undone — ${s.total} of them — ` +
      `in <em>${fmtTime(ms)}</em>.<br><br>` +
      `${razedLine}<br><br>` +
      (best === ms ? `<em>A new best for this village.</em>` : `Best here: ${fmtTime(best)}.`) +
      ` <em>+${relics}</em> relics gathered.` +
      breakdown + duelPanelHtml(mine),
      "March again", () => startCity(s!.level),
      "Choose another", () => showPicker(),
    );
    wireDuelShare(mine);
  }

  function onLost(): void {
    if (!s) return;
    const relics = s.kills * RELIC_PER_KILL; // the felled still leave their relics
    recordFall(s.desecCount, s.scenery.filter((n) => n.risen).length, relics);
    const mine = myDuelRun("lost", 0);
    showOverlay(
      "Your march is broken",
      `The watch of <em>${s.level.name}</em> cut you down with ` +
      `<em>${aliveKnights(s)}</em> knights still standing.<br><br>` +
      `You had razed <em>${s.desecCount}</em> of ${s.housesTotal} houses ` +
      `and raised <em>${s.raisedTotal}</em> of the dead.<br><br>` +
      (relics > 0 ? `The fallen leave <em>+${relics}</em> relics behind. ` : ``) +
      `<em>The grave is patient. March again.</em>` +
      duelPanelHtml(mine),
      "Try again", () => startCity(s!.level),
      "Choose another", () => showPicker(),
    );
    wireDuelShare(mine);
  }

  function showPicker(selId?: string): void {
    s = null; running = false;
    introHold = false; clearTimeout(introHoldTimer);
    mmEl.style.display = "none";
    const l = loadNecroLegacy();
    // The selected village — a still-locked one can never be the selection (its
    // button is disabled), so the March button below always targets open ground.
    let sel = levelById(selId || "") || LEVELS[0];
    if (!villageUnlocked(sel, l)) sel = LEVELS[0];
    const card = sel.art ? `<img class="city-art" src="${sel.art}" alt="">` : "";
    // The campaign chapter for the selected village — the prologue stands in
    // front of the very first march (before any village is overrun), then each
    // village tells its own chapter, naming the road on.
    const firstEver = l.overruns === 0 && Object.keys(l.best).length === 0;
    const story = firstEver && sel.id === LEVELS[0].id
      ? `<p class="story-pre">${PROLOGUE}</p><p class="city-story">${sel.story}</p>`
      : `<p class="city-story"><span class="story-ch">March ${storyChapter(sel)}</span>${sel.story}</p>`;
    let html =
      card + story +
      `<p class="lede">Choose a village to march upon. March onto an open grave to ` +
      `raise skeletons — they cost souls and hunt the knights on their own. Raze the ` +
      `houses to heal your horde, weave around the wells and altars, and run the ` +
      `causeways to outpace the watch. Defeat every knight and the village is overrun.` +
      `</p><div class="cities">`;
    for (let i = 0; i < LEVELS.length; i++) {
      const lv = LEVELS[i];
      const done = l.best[lv.id];
      const open = villageUnlocked(lv, l);
      const ch = `<span class="city-ch">${ROMAN[i] ?? i + 1}</span>`;
      if (!open) {
        // A locked village keeps its mystery: name veiled behind its watch, the
        // road there dark until the village before it is overrun.
        const prev = LEVELS[i - 1];
        html +=
          `<button class="city locked" disabled>` +
          `<span class="city-name">${ch}A dark village <span class="legacy-new">locked</span></span>` +
          `<span class="city-line">Overrun ${prev.name} to open the road here.</span></button>`;
        continue;
      }
      const mark = done ? ` <span class="legacy-new">overrun ${fmtTime(done)}</span>` : "";
      html +=
        `<button class="city${lv.id === sel.id ? " sel" : ""}" data-id="${lv.id}">` +
        `<span class="city-name">${ch}${lv.name}${mark}</span>` +
        `<span class="city-line">${lv.epigraph}</span></button>`;
    }
    html += `</div>`;

    // Raising-rites — the unlockable pentagrams, each calling up its own skeleton
    // kind. Marches bank relics; spend them here to learn a rite, then equip it.
    html +=
      `<div class="legacy"><div class="legacy-head">` +
      `Raising-rites <span class="legacy-new">${l.relics} relics</span></div></div>` +
      `<div class="ptypes">`;
    for (const t of RAISE_TYPES) {
      const owned = l.unlocked.includes(t.id);
      const equipped = l.equipped === t.id;
      const afford = l.relics >= t.cost;
      let badge: string, act: string, disabled = false;
      if (equipped) { badge = ` <span class="legacy-new">equipped</span>`; act = ""; disabled = true; }
      else if (owned) { badge = ""; act = "equip"; }
      else if (afford) { badge = ` <span class="legacy-new">${t.cost} relics</span>`; act = "unlock"; }
      else { badge = ` <span class="ptype-cost">${t.cost} relics</span>`; act = ""; disabled = true; }
      const verb = act === "equip" ? "Equip" : act === "unlock" ? "Learn" : equipped ? "Equipped" : "Locked";
      html +=
        `<button class="ptype${equipped ? " sel" : ""}" data-id="${t.id}" data-kind="rite" data-act="${act}"${disabled ? " disabled" : ""}>` +
        `<span class="city-name"><span class="ptype-swatch" style="background:${t.star};box-shadow:0 0 6px ${t.ring}"></span>${t.name}${badge}</span>` +
        `<span class="city-line">${t.desc}</span>` +
        `<span class="ptype-verb">${verb}</span></button>`;
    }
    html += `</div>`;

    // Perks — the necromancer's craft. One passive bargain equipped per march, bought
    // with the same relics that buy rites. Mirrors the rite shop, button for button.
    html +=
      `<div class="legacy"><div class="legacy-head">Perks <span class="legacy-new">one per march</span></div></div>` +
      `<div class="ptypes">`;
    for (const p of PERKS) {
      const owned = l.perksUnlocked.includes(p.id);
      const equipped = l.perkEquipped === p.id;
      const afford = l.relics >= p.cost;
      let badge: string, act: string, disabled = false;
      if (equipped) { badge = ` <span class="legacy-new">equipped</span>`; act = ""; disabled = true; }
      else if (owned) { badge = ""; act = "equip"; }
      else if (afford) { badge = ` <span class="legacy-new">${p.cost} relics</span>`; act = "unlock"; }
      else { badge = ` <span class="ptype-cost">${p.cost} relics</span>`; act = ""; disabled = true; }
      const verb = act === "equip" ? "Equip" : act === "unlock" ? "Strike pact" : equipped ? "Equipped" : "Locked";
      html +=
        `<button class="ptype${equipped ? " sel" : ""}" data-id="${p.id}" data-kind="perk" data-act="${act}"${disabled ? " disabled" : ""}>` +
        `<span class="city-name"><span class="ptype-swatch" style="background:#b98cff;box-shadow:0 0 6px #7a4dff"></span>${p.name}${badge}</span>` +
        `<span class="city-line">${p.desc}</span>` +
        `<span class="ptype-verb">${verb}</span></button>`;
    }
    html += `</div>`;

    if (l.runs > 0) {
      html +=
        `<div class="legacy"><div class="legacy-head">Your marches</div><dl>` +
        `<div><dt>Marches</dt><dd>${l.runs}</dd></div>` +
        `<div><dt>Villages overrun</dt><dd>${l.overruns}</dd></div>` +
        `<div><dt>Houses razed</dt><dd>${l.housesRazed}</dd></div>` +
        `<div><dt>Bone-totems raised</dt><dd>${l.totemsRaised}</dd></div></dl></div>`;
    }

    showOverlay(
      "The Necromancer's March", html, `March upon ${sel.name}`, () => startCity(sel),
    );
    const img = ovBody.querySelector<HTMLImageElement>(".city-art");
    if (img) img.onerror = () => { img.style.display = "none"; };
    overlay.querySelectorAll<HTMLButtonElement>(".city").forEach((b) => {
      b.onclick = () => {
        const lv = levelById(b.dataset.id || "");
        if (lv) showPicker(lv.id);
      };
    });
    // Learn / equip a rite or strike / equip a perk, then re-render so the new
    // ownership and equip show. One handler over both shops, branched on data-kind.
    overlay.querySelectorAll<HTMLButtonElement>(".ptype").forEach((b) => {
      const id = b.dataset.id || "", act = b.dataset.act || "", kind = b.dataset.kind || "rite";
      if (!act) return;
      b.onclick = () => {
        if (kind === "perk") {
          if (act === "unlock") { unlockPerk(id); equipPerk(id); }
          else if (act === "equip") equipPerk(id);
        } else {
          if (act === "unlock") { unlockRite(id); equipRite(id); }
          else if (act === "equip") equipRite(id);
        }
        showPicker(sel.id);
      };
    });
  }

  // ---------- Start screen + sharing the game ----------
  // Inside the native app (Capacitor) the page is served from the app shell
  // itself — https://localhost / capacitor://localhost — an origin that means
  // nothing to whoever receives the link. So a shared link (and a duel token,
  // and the QR) always points at the public site instead; on the web it stays
  // the page you are standing on.
  const PUBLIC_SITE = "https://aoprisan.github.io/lightbringer/";
  function gameUrl(): string {
    const native = typeof (globalThis as any).Capacitor !== "undefined";
    return native ? PUBLIC_SITE + "necro.html" : location.origin + location.pathname;
  }

  function showStart(): void {
    s = null; running = false;
    mmEl.style.display = "none";
    const body =
      `<img class="start-logo" src="./art/necro-logo.png" alt="The Necromancer's March">` +
      `<p class="frx-quote">“They named the dimming 'mercy.' We named it a beginning.”</p>` +
      `<div class="start-share">` +
      `<button class="start-act" data-act="link">Share game link</button></div>`;
    showOverlay("The Necromancer's March", body, "Begin the march", () => showPicker());
    ovBtn2.style.display = "none";
    ovBody.querySelectorAll<HTMLImageElement>("img").forEach((im) => {
      im.onerror = () => { im.style.display = "none"; };
    });
    ovBody.querySelectorAll<HTMLButtonElement>(".start-act").forEach((b) => {
      b.onclick = () => { if (b.dataset.act === "link") void shareGameLink(); };
    });
  }

  async function shareGameLink(): Promise<void> {
    const url = gameUrl();
    const nav = navigator as Navigator & { share?: (d: unknown) => Promise<void> };
    if (nav.share) {
      try { await nav.share({ title: "The Necromancer's March", text: "Raise the dead and overrun the village.", url }); return; }
      catch (e) { if ((e as { name?: string }).name === "AbortError") return; }
    }
    try { await navigator.clipboard.writeText(url); showToast("Game link copied to the clipboard."); }
    catch { showToast(url); }
  }

  byId("reset").addEventListener("click", () => showPicker());

  // Fetch the newest deployed version. The shell is network-first, so a reload is
  // enough to pick it up. This must never delete the offline copy: pressed with no
  // connection, that would leave the player with no game at all — so the server is
  // probed first and, when unreachable, nothing changes. (Verbatim in all five.)
  const refreshBtn = byId("refresh");
  refreshBtn.addEventListener("click", async () => {
    const label = refreshBtn.textContent;
    refreshBtn.textContent = "Updating…";
    try {
      const probe = await fetch("./sw.js", { cache: "no-store" });
      if (!probe.ok) throw new Error("unreachable");
      const reg = await navigator.serviceWorker?.getRegistration();
      await reg?.update();
      location.reload();
    } catch {
      refreshBtn.textContent = "Offline";
      setTimeout(() => { refreshBtn.textContent = label; }, 2000);
    }
  });

  setupZoom();
  clampCam();
  applyCam();
  // A duel link opens straight onto the gauntlet; anything malformed (or from a
  // sibling game) decodes to null and the ordinary title screen stands.
  const duelToken = new URLSearchParams(location.search).get("duel");
  const gauntlet = duelToken ? decodeDuel(duelToken) : null;
  if (gauntlet) showDuelIntro(gauntlet); else showStart();
}

// ---------- Service worker registration (offline play) ----------
if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" })
      .then((reg) => { reg.update().catch(() => {}); })
      .catch(() => {});
  });
}

// ---------- Test seam ----------
// Mirrors app.ts/pentagram.ts: a headless harness sets __NECRO_TEST__ and reads
// the sim off __necro instead of the shell ever starting.
const testGlobal = globalThis as unknown as {
  __NECRO_TEST__?: boolean;
  __necro?: Record<string, unknown>;
};
if (typeof globalThis !== "undefined" && testGlobal.__NECRO_TEST__) {
  testGlobal.__necro = {
    generateNecroVillage, buildArena, freshNecro, stepMarch,
    stepRaise, stepMinions, stepKnights, stepBolts, stepDesecrate, stepHouses, stepAltar, stepWisps, stepMotes,
    killKnight, hurtKnight, killMinion, stepMiasma, desecrateHouse, reconsecrateHouse, nearScar,
    stepToll, marchReadout,
    nearestKnight, nearestMinion,
    aliveKnights, aliveMinions, clearedPct, houseReadout, scoreRun, difficultyMult,
    LEVELS, levelById, villageUnlocked, storyChapter, PROLOGUE, EPILOGUE,
    weaveSegments, closestOnSegment, segsCross, barricadeBetween, pushOut, pentagramPath,
    render, scaffold, scenerySprite, spriteFor,
    loadNecroLegacy, saveNecroLegacy, recordOverrun, recordFall, emptyNecroLegacy,
    RAISE_TYPES, raiseTypeById, unlockRite, equipRite,
    encodeDuel, decodeDuel, duelVerdict, rivalKillsAt, sanitizeName, mulberry32, GAME_TAG,
    PERKS, perkById, perkMods, unlockPerk, equipPerk,
    K: {
      W, H, HERO_HP, HERO_RADIUS, HERO_IFRAMES_MS, HERO_SPEED, HERO_KNOCKBACK,
      SOUL_START, RAISE_COST, RAISE_MIN, RAISE_MAX, GRAVE_REACH, GRAVE_RADIUS,
      GRAVE_RAISES, GRAVE_COOLDOWN_MS, SOUL_PER_KILL,
      HERO_STILL_MAXSPEED, PENTA_CHARGE_MS, PENTA_RAISE_AT, PENTA_RADIUS, PENTA_SPIN,
      PENTA_OVERCHARGE_MS, OVERCHARGE_EXTRA_COST, CHAMPION_HP_MUL, CHAMPION_DMG_MUL, CHAMPION_SIZE_MUL,
      MOTE_DROP_CHANCE, MOTE_TTL_MS, MOTE_RADIUS, FRENZY_MS, FRENZY_HASTE, FRENZY_DMG_MUL,
      TOLL_FIRST_MS, TOLL_INTERVAL_MS, TOLL_ACCEL, TOLL_ROUSE_BASE, TOLL_ROUSE_GROWTH, TOLL_FLASH_MS,
      FERVOR_PER_KILL, FERVOR_WINDOW_MS, FERVOR_DECAY_MS, FERVOR_DMG, FERVOR_SPEED,
      PLAGUE_CLOUD_MS, PLAGUE_CLOUD_R, PLAGUE_CLOUD_DPS,
      SOUL_PER_RAZE, SOUL_REGEN_MS, SOUL_REGEN_TO,
      RELIC_SCORE_DIV, RELIC_PER_KILL,
      WISP_DROP_CHANCE, WISP_SOULS, WISP_TTL_MS, WISP_RADIUS,
      MINION_HP, MINION_SPEED, MINION_RADIUS, MINION_DMG, MINION_ATTACK_CD,
      MINION_ATTACK_REACH, MINION_SEP, MINION_FOLLOW_DIST, MINION_AGGRO, MINION_CAP,
      KNIGHT_HP, KNIGHT_SPEED, KNIGHT_RADIUS, KNIGHT_DMG, KNIGHT_ATTACK_CD,
      KNIGHT_ATTACK_REACH, KNIGHT_SEP, KNIGHT_PER_POST, AGGRO_RADIUS,
      KNIGHT_WANDER_SPEED, KNIGHT_LEASH, CLEANUP_AGGRO_FRAC, CAPTAIN_HP_MUL, CAPTAIN_DMG,
      PRIEST_HP_MUL, PRIEST_CHARGE_MS, PRIEST_SMITE_RANGE, PRIEST_SMITE_MS,
      PRIEST_SMITE_WINDUP_MS, PRIEST_SWARM_RADIUS, PRIEST_SWARM_SLOW, PRIEST_BLOCK_HALF,
      CROSSBOW_HP_MUL, CROSSBOW_RANGE, CROSSBOW_STANDOFF, CROSSBOW_SHOOT_CD,
      BOLT_SPEED, BOLT_DMG, BOLT_TTL_MS,
      BANNER_HP_MUL, BANNER_RADIUS, BANNER_HASTE, BANNER_DMG_MUL, BANNER_HEAL,
      MENDER_HP_MUL, MENDER_RANGE, MENDER_STANDOFF, MENDER_HEAL,
      PALADIN_HP_MUL, PALADIN_ARMOR, PALADIN_MIN_DMG,
      MARSHAL_HP_MUL, MARSHAL_CHARGE_CD, MARSHAL_CHARGE_MS, MARSHAL_CHARGE_SPEED,
      MARSHAL_CHARGE_RANGE, MARSHAL_IMPACT_DMG, MARSHAL_KNOCKBACK,
      OBSTACLE_RADIUS, BARRICADE_HALF, CAUSEWAY_HALF, CAUSEWAY_BOOST,
      DESEC_REACH, DESEC_HEAL, HEAL_CAP, HOUSE_RISE_MS, TOTEM_RADIUS, TOTEM_DMG,
      RECONSECRATE_REACH, RECONSECRATE_MS, SCAR_RADIUS,
      ALTAR_TRIGGER_REACH, ALTAR_BURST_R, ALTAR_BURST_DMG,
      SCORE_PER_KNIGHT, SCORE_SURVIVAL_MAX, SCORE_UNTOUCHED, HIT_FLASH_MS,
    },
  };
} else {
  start();
}

// This trailing export makes necro.ts a *module* (its top-level names are
// module-scoped), so it compiles in the same project as app.ts (a classic global
// script) and pentagram.ts without their identically-named declarations (W, el,
// render, start, LEVELS, …) colliding. The page loads it with <script
// type="module">; the test loads it via dynamic import().
export {};

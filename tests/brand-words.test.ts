import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { builderArgs, isMainModule, pack, readAsarText, unescapeText } from "../scripts/brand.ts";
import { brandApplies, brandPlugin, readBrand } from "../scripts/brand-vite.ts";
import { leftovers, ownNotice, swapBrand } from "../scripts/brand-words.ts";
import { scratchDir } from "./helpers/scratchDirs";

// The fork's word swap (docs/fork-brand.md): the captain asked for the name
// Miko Crew everywhere a person reads it, with upstream's words left in the
// source, and kept the identity names (app id, folders, commands, company).
const NAME = "Miko Crew";
const REPOSITORY = "doitdigital0495/miko-crew";
const CATALOGS = join(process.cwd(), "src/shared/i18n/messages");

function catalogText(tag: string): string {
  return readdirSync(join(CATALOGS, tag))
    .map((file) => readFileSync(join(CATALOGS, tag, file), "utf8"))
    .join("\n");
}

describe("the name setting", () => {
  it("names the product and a repository", () => {
    const brand = readBrand(process.cwd());
    expect(brand.name).toBe(NAME);
    expect(brand.repository).toMatch(/^[\w.-]+\/[\w.-]+$/);
  });
});

describe("swapping the catalogs' words", () => {
  const tags = readdirSync(CATALOGS);

  it("leaves only the company's name and file or path forms in any of the languages", () => {
    expect(tags).toHaveLength(12);
    const kept = /^( Labs\b|\.(exe|app|zip|dmg|deb|txt|json)\b|[\\/]|-LICENSE|-\$\{)/;
    for (const tag of tags) {
      const swapped = swapBrand(catalogText(tag), NAME, "catalog");
      for (const match of swapped.matchAll(/\bInfinitary/g)) {
        const at = match.index ?? 0;
        const after = swapped.slice(at + match[0].length, at + 24);
        expect(after, `${tag}: ${swapped.slice(at, at + 40)}`).toMatch(kept);
      }
      expect(swapped, tag).toContain(NAME);
    }
  });

  it("keeps the company's name in every language", () => {
    for (const tag of tags) {
      const source = catalogText(tag);
      const swapped = swapBrand(source, NAME, "catalog");
      expect(swapped.match(/Infinitary Labs/g)?.length ?? 0, tag).toBe(
        source.match(/Infinitary Labs/g)?.length ?? 0,
      );
    }
  });

  it("writes a for an before the name in English", () => {
    const source = catalogText("en");
    expect(source).toMatch(/\ban Infinitary\b/);
    const swapped = swapBrand(source, NAME, "catalog");
    expect(swapped).not.toMatch(/\ban Miko Crew\b/i);
    expect(swapped).toMatch(/\ba Miko Crew\b/);
  });

  it("drops French elisions the name does not take", () => {
    const source = catalogText("fr");
    expect(source).toMatch(/d’Infinitary/);
    const swapped = swapBrand(source, NAME, "catalog");
    expect(swapped).toContain("d’Infinitary".replace("d’Infinitary", "de Miko Crew"));
    expect(swapped).not.toMatch(/[dlnjmtsc]['’]Miko/i);
    expect(swapped).not.toMatch(/qu['’]Miko/i);
  });

  it("joins the name into German compounds and gives it a German plural", () => {
    const source = catalogText("de");
    expect(source).toMatch(/Infinitary-Ve/);
    expect(source).toMatch(/\bInfinitarys\b/);
    const swapped = swapBrand(source, NAME, "catalog");
    expect(swapped).toContain("Miko-Crew-Ve");
    expect(swapped).toContain("Miko Crews");
    expect(swapped).not.toMatch(/Miko Crew-[A-Z]/);
  });

  it("keeps the name's particles in Korean and Japanese", () => {
    expect(swapBrand("Infinitary를 업데이트", NAME, "catalog")).toBe("Miko Crew를 업데이트");
    expect(swapBrand("からInfinitaryを起動", NAME, "catalog")).toBe("からMiko Crewを起動");
  });
});

describe("the project's own links", () => {
  it("names the fork's project where the first-person words name the maker", () => {
    const words =
      "Turn /feedback into one report for Infinitary's maker. Report it to Infinitary’s maker.";
    expect(swapBrand(words, NAME, "code")).toBe(
      "Turn /feedback into one report for the Miko Crew project. Report it to the Miko Crew project.",
    );
    expect(swapBrand("Feedback for Infinitary's maker", NAME, "catalog")).toBe(
      "Feedback for the Miko Crew project",
    );
  });

  it("keeps the notice's facts and swaps its links, the Discord line and who the mark goes to", () => {
    const source = readFileSync(join(process.cwd(), "packaging/alpha-notice.txt"), "utf8");
    const own = ownNotice(source, REPOSITORY);
    expect(own).not.toMatch(/infinitary-labs\/infinitary-apps|getinfinitary\.com|discord/);
    expect(own).toContain(
      `The privacy policy is at https://github.com/${REPOSITORY}/blob/main/PRIVACY.md.`,
    );
    expect(own).toContain("It can send back two things.");
    expect(own).toContain("only when the running app has a destination for them");
    expect(own).toContain("a site ID set without a host sends them to Infinitary Labs");
    expect(own).toContain(
      "an installed Mac or Linux copy that checks for updates also tells the server it reads",
    );
    expect(own).toContain(
      "a Windows copy, and a copy run from source or installed with Homebrew, sends no such mark",
    );
    expect(own).not.toContain("so Infinitary Labs, Inc. can see");
    expect(own).not.toContain("tells Infinitary Labs");
  });
});

describe("what keeps the old name", () => {
  it("leaves file names, folders, commands and the app's own words about files", () => {
    for (const kept of [
      "Infinitary.exe",
      "Infinitary.app/Contents/MacOS",
      "Infinitary-LICENSE.txt",
      "%APPDATA%\\Infinitary\\data",
      "/Library/Application Support/Infinitary",
      "Infinitary-${version}-windows-x64.zip",
      "Infinitary Labs, Inc.",
    ]) {
      expect(swapBrand(kept, NAME, "catalog"), kept).toBe(kept);
    }
  });

  it("keeps the header and the trailer the app sends and reads, and the article before a kept name", () => {
    for (const mode of ["catalog", "code"] as const) {
      expect(swapBrand('"Infinitary-Active": "1"', NAME, mode), mode).toBe(
        '"Infinitary-Active": "1"',
      );
      expect(swapBrand("Infinitary-Outside-Pull-Request: 12", NAME, mode), mode).toBe(
        "Infinitary-Outside-Pull-Request: 12",
      );
      expect(swapBrand("an Infinitary.exe file", NAME, mode), mode).toBe("an Infinitary.exe file");
    }
    expect(swapBrand("Infinitary-Fenster", NAME, "code")).toBe("Infinitary-Fenster");
  });

  it("swaps only sentences in a bundled module, never a bare name or a service's label", () => {
    const code = [
      'throw new Error("Infinitary stopped this turn to update before it started.");',
      'const APP_GIT_NAME = "Infinitary";',
      'serviceName: "Infinitary Disk Discovery",',
      "userAgent: `Infinitary/${version}`",
      "io.say([`Infinitary ${context.version} · connected`])",
      "`${name} runs an older Infinitary that cannot reach the other copies.`",
    ].join("\n");
    expect(swapBrand(code, NAME, "code")).toBe(
      [
        'throw new Error("Miko Crew stopped this turn to update before it started.");',
        'const APP_GIT_NAME = "Infinitary";',
        'serviceName: "Infinitary Disk Discovery",',
        "userAgent: `Infinitary/${version}`",
        "io.say([`Infinitary ${context.version} · connected`])",
        "`${name} runs an older Miko Crew that cannot reach the other copies.`",
      ].join("\n"),
    );
  });

  it("swaps a bare name only in a file that shows one", () => {
    const code = 'tray.setToolTip("Infinitary");';
    expect(swapBrand(code, NAME, "code")).toBe(code);
    expect(swapBrand(code, NAME, "code", { bare: true })).toBe('tray.setToolTip("Miko Crew");');
    expect(swapBrand("<title>Infinitary</title>", NAME, "code", { bare: true })).toBe(
      "<title>Miko Crew</title>",
    );
  });
});

describe("the build's plugin", () => {
  it("changes nothing unless a fork release build asks for the name", () => {
    expect(brandApplies({})).toBe(false);
    expect(brandApplies({ INFINITARY_BRAND: "apply" })).toBe(true);
    const plugin = brandPlugin(process.cwd());
    const transform = plugin.transform as (code: string, id: string) => { code: string } | null;
    const id = join(process.cwd(), "src/main/runCommand.ts");
    const code = 'const words = "Infinitary could not start";';
    const before = process.env.INFINITARY_BRAND;
    try {
      delete process.env.INFINITARY_BRAND;
      expect(transform.call({}, code, id)).toBeNull();
      process.env.INFINITARY_BRAND = "apply";
      expect(transform.call({}, code, id)?.code).toBe('const words = "Miko Crew could not start";');
      expect(transform.call({}, code, join(process.cwd(), "node_modules/x/index.js"))).toBeNull();
    } finally {
      if (before === undefined) delete process.env.INFINITARY_BRAND;
      else process.env.INFINITARY_BRAND = before;
    }
  });
});

describe("the build's plugin and the pinned frame script", () => {
  it("leaves the frame bridge script's bytes alone, since the CSP pins their hash", () => {
    const file = "src/shared/plugins/frameScript.ts";
    const source = readFileSync(join(process.cwd(), file), "utf8");
    // The script's own comments say "Infinitary", so a swap would change the pinned bytes.
    expect(swapBrand(source, NAME, "code")).not.toBe(source);
    const plugin = brandPlugin(process.cwd());
    const transform = plugin.transform as (code: string, id: string) => { code: string } | null;
    const before = process.env.INFINITARY_BRAND;
    try {
      process.env.INFINITARY_BRAND = "apply";
      expect(transform.call({}, source, join(process.cwd(), file))).toBeNull();
    } finally {
      if (before === undefined) delete process.env.INFINITARY_BRAND;
      else process.env.INFINITARY_BRAND = before;
    }
  });
});

describe("packing text outside the bundles", () => {
  it("swaps a command's messages but not its comments, and keeps command names", () => {
    const root = scratchDir("inf-brand-pack-");
    mkdirSync(join(root, "resources/axi-bin"), { recursive: true });
    writeFileSync(
      join(root, "resources/axi-bin/infinitary-axi"),
      readFileSync(join(process.cwd(), "resources/axi-bin/infinitary-axi"), "utf8"),
    );
    mkdirSync(join(root, "packaging"), { recursive: true });
    writeFileSync(
      join(root, "packaging/alpha-notice.txt"),
      readFileSync(join(process.cwd(), "packaging/alpha-notice.txt"), "utf8"),
    );
    mkdirSync(join(root, "packaging/linux/launcher"), { recursive: true });
    writeFileSync(
      join(root, "packaging/linux/launcher/infinitary"),
      readFileSync(join(process.cwd(), "packaging/linux/launcher/infinitary"), "utf8"),
    );
    expect(pack(root, NAME, REPOSITORY).sort()).toEqual([
      "packaging/alpha-notice.txt",
      "packaging/linux/launcher/infinitary",
      "resources/axi-bin/infinitary-axi",
    ]);
    // The Linux launcher answers --version itself, and the package check reads that line.
    const launcher = readFileSync(join(root, "packaging/linux/launcher/infinitary"), "utf8");
    expect(launcher).toContain('echo "Miko Crew $VERSION"');
    expect(launcher).toContain('APP="$DIR/infinitary"');
    const command = readFileSync(join(root, "resources/axi-bin/infinitary-axi"), "utf8");
    expect(command).toContain("error: Miko Crew is not open, so %s cannot reach it");
    expect(command).toContain("# Infinitary's task commands on a crewmate's search path");
    expect(command).toContain("infinitary-axi");
    const notice = readFileSync(join(root, "packaging/alpha-notice.txt"), "utf8");
    expect(notice).toContain("Miko Crew is in alpha");
    // The diagnostics sentence is conditional: a build configured with a destination still sends them.
    expect(notice).toContain("only when the running app has a destination for them");
    // The project's own links, and no link to the project it was made from (the captain's ask: links go to the fork's repository).
    expect(notice).toContain(`https://github.com/${REPOSITORY}.`);
    expect(notice).toContain(`https://github.com/${REPOSITORY}/blob/main/PRIVACY.md.`);
    expect(notice).not.toContain("infinitary-labs/infinitary-apps");
    expect(notice).not.toContain("getinfinitary.com");
    expect(notice).not.toContain("discord.gg");
    expect(notice).toContain("also tells the server it reads on that check");
  });

  // The plan's "Android label Miko Crew": the real manifest and an English and a German strings.xml, packed.
  it("names the Android label and strings, and keeps resource names", () => {
    const root = scratchDir("inf-brand-android-");
    const files = [
      "android/app/src/main/AndroidManifest.xml",
      "android/app/src/main/res/values/strings.xml",
      "android/app/src/main/res/values-de/strings.xml",
    ];
    for (const file of files) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), readFileSync(join(process.cwd(), file), "utf8"));
    }
    expect(pack(root, NAME, REPOSITORY).sort()).toEqual([...files].sort());
    const read = (file: string) => readFileSync(join(root, file), "utf8");
    expect(read(files[0] as string)).toContain(`android:label="${NAME}"`);
    expect(read(files[0] as string)).not.toContain('android:label="Infinitary"');
    const english = read(files[1] as string);
    expect(english).toContain(
      '<string name="phoneJoinGetInfinitary">Get Miko Crew for your computer</string>',
    );
    expect(english).toContain(
      '<string name="phoneJoinWelcomeTitle">Welcome aboard Miko Crew</string>',
    );
    expect(read(files[2] as string)).toContain(
      '<string name="phoneJoinGetInfinitary">Miko Crew für deinen Computer laden</string>',
    );
    // Android spells the apostrophe as a backslash escape; the feedback words still name the fork's project.
    expect(english).toContain(
      '<string name="composerHintFeedback">%1$s: tell the Miko Crew project about a problem or an idea</string>',
    );
    expect(english).toContain(
      '<string name="feedbackTaskTitle">Feedback for the Miko Crew project</string>',
    );
    expect(english).toContain(
      '<string name="settingsRunbookFeedbackDescription">Turns /feedback into an issue for the Miko Crew project that you review before it is published.</string>',
    );
  });

  it("starts as the program on a Windows path as well as a POSIX one", () => {
    expect(
      isMainModule("D:\\a\\app\\scripts\\brand.ts", "file:///D:/a/app/scripts/brand.ts", true),
    ).toBe(true);
    expect(
      isMainModule("/work/app/scripts/brand.ts", "file:///work/app/scripts/brand.ts", false),
    ).toBe(true);
    expect(
      isMainModule("/work/app/scripts/other.ts", "file:///work/app/scripts/brand.ts", false),
    ).toBe(false);
  });

  it("finds a shown name the swap would change, and nothing once swapped or in a file name", () => {
    expect(leftovers("Infinitary is in alpha.", "catalog").map((hit) => hit.index)).toEqual([0]);
    expect(leftovers("Miko Crew is in alpha.", "catalog")).toEqual([]);
    expect(leftovers("Open Infinitary.exe from Infinitary Labs, Inc.", "catalog")).toEqual([]);
    // A comment in the CSP-pinned frame script, which the swap never touches.
    expect(leftovers("// for a body written before the Infinitary rename.", "code")).toEqual([]);
    expect(leftovers("Infinitary rename is shown here.", "code")).toHaveLength(1);
  });

  it("names the Windows and Linux packages", () => {
    expect(builderArgs("win", NAME)).toEqual([
      "-c.productName=Miko Crew",
      "-c.nsis.shortcutName=Miko Crew",
    ]);
    expect(builderArgs("linux", NAME)).toEqual(["-c.linux.desktop.entry.Name=Miko Crew"]);
  });

  it("reads an asar's text files and unescapes the build's letters", () => {
    const body = Buffer.from("const a = 'd\\u2019Infinitary';");
    const json = Buffer.from(
      JSON.stringify({
        files: { out: { files: { "main.js": { size: body.length, offset: "0" } } } },
      }),
    );
    const padded = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4)]);
    const header = Buffer.alloc(16);
    header.writeUInt32LE(4, 0);
    header.writeUInt32LE(8 + padded.length, 4);
    header.writeUInt32LE(4 + padded.length, 8);
    header.writeUInt32LE(json.length, 12);
    const archive = scratchDir("inf-brand-asar-");
    writeFileSync(join(archive, "app.asar"), Buffer.concat([header, padded, body]));
    const files = readAsarText(join(archive, "app.asar"));
    expect(files.map((file) => file.path)).toEqual(["out/main.js"]);
    expect(unescapeText(files[0]?.text ?? "")).toBe("const a = 'd’Infinitary';");
  });
});

describe("the Linux workflow's two builds", () => {
  // Both builds ship in a fork release, and the package check on each expects
  // the fork's name, so a build left out would fail it only on that chip.
  const workflow = readFileSync(
    join(process.cwd(), ".github/workflows/linux-packages.yml"),
    "utf8",
  );
  const jobs = workflow.split(/^ {2}(?=[a-z0-9-]+:\n {4}name:)/m);

  it.each(["build", "build-arm64"])(
    "%s swaps the pack text, builds under the name and checks the result",
    (job) => {
      const body = jobs.find((text) => text.startsWith(`${job}:\n`)) ?? "";
      expect(body).not.toBe("");
      expect(body).toContain("INFINITARY_BRAND: ${{ inputs.brand && 'apply' || '' }}");
      expect(body).toContain("node scripts/brand.ts pack");
      expect(body).toContain("node scripts/brand.ts builder-args linux");
      expect(body).toContain("node scripts/brand.ts check --app dist/");
    },
  );
});

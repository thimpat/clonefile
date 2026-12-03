const chai = require("chai");
const expect = chai.expect;

const chaiFiles = require("chai-files");
chai.use(chaiFiles);
const {file, dir} = chaiFiles;

const shell = require("shelljs");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {spawnSync} = require("child_process");

const cloneFile = `../index.cjs`;

const packageJson = require("../package.json");

const testPath = __dirname;

describe("CloneFile CJS", function ()
{
    this.timeout(20000);

    before(async function ()
    {
        process.chdir(testPath);
    });


    for (const flag of ["--clone", "--preserve-metadata"])
    {
        it(`preserves file metadata for multiple targets with ${flag}`, () =>
        {
            const folder = fs.mkdtempSync(path.join(os.tmpdir(), "clonefile-metadata-"));
            const source = path.join(folder, "source café.txt");
            const targets = ["first.txt", "second.txt"].map(name => path.join(folder, name));
            try
            {
                fs.writeFileSync(source, "preserve me");
                fs.utimesSync(source, 946684801, 946684805);
                if (process.platform === "win32")
                {
                    const command = "[IO.File]::SetCreationTimeUtc($env:CLONEFILE_TEST_SOURCE, [DateTime]::new(1996, 1, 2, 3, 4, 5, [DateTimeKind]::Utc))";
                    const seeded = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
                        encoding: "utf8",
                        env: {...process.env, CLONEFILE_TEST_SOURCE: source}
                    });
                    expect(seeded.status, seeded.stderr).to.equal(0);
                    fs.chmodSync(source, 0o444);
                }
                else
                {
                    fs.chmodSync(source, 0o750);
                }
                const original = fs.statSync(source);

                const result = spawnSync(process.execPath, [cloneFile, flag, source, ...targets], {encoding: "utf8"});
                expect(result.status, result.stderr).to.equal(0);
                for (const target of targets)
                {
                    const copied = fs.statSync(target);
                    expect(copied.atimeMs).to.equal(original.atimeMs);
                    expect(copied.mtimeMs).to.equal(original.mtimeMs);
                    if (process.platform === "win32")
                    {
                        expect(original.birthtimeMs).to.equal(Date.UTC(1996, 0, 2, 3, 4, 5));
                        expect(copied.birthtimeMs).to.equal(original.birthtimeMs);
                        expect(copied.mode & 0o200).to.equal(0);
                    }
                    else
                    {
                        expect(copied.mode & 0o7777).to.equal(original.mode & 0o7777);
                        expect(copied.uid).to.equal(original.uid);
                        expect(copied.gid).to.equal(original.gid);
                    }
                    expect(fs.readFileSync(target, "utf8")).to.equal("preserve me");
                }
            }
            finally
            {
                if (process.platform === "win32")
                {
                    for (const file of [source, ...targets])
                    {
                        if (fs.existsSync(file))
                        {
                            fs.chmodSync(file, 0o666);
                        }
                    }
                }
                fs.rmSync(folder, {recursive: true, force: true});
            }
        });
    }

    it("strictly clones file metadata and reports refused targets", function ()
    {
        if (process.platform !== "linux" && process.platform !== "win32")
        {
            this.skip();
        }

        const folder = fs.mkdtempSync(path.join(os.tmpdir(), "clonefile-strict-"));
        const source = path.join(folder, "source.txt");
        const target = path.join(folder, "target.txt");
        const run = (program, args, env = process.env) =>
        {
            const result = spawnSync(program, args, {encoding: "utf8", env});
            expect(result.status, result.stderr).to.equal(0);
            return result.stdout.trim();
        };
        const powershell = (command, filepath) => run("powershell.exe",
            ["-NoProfile", "-NonInteractive", "-Command", command], {...process.env, STRICT_PATH: filepath});

        try
        {
            fs.writeFileSync(source, "strict metadata");
            if (process.platform === "linux")
            {
                run("python3", ["-c", `
import os, struct, sys
p = sys.argv[1]
os.setxattr(p, "user.clonefile", bytes([0, 255]))
entries = [(1, 6, -1), (2, 4, 65534), (4, 4, -1), (16, 4, -1), (32, 0, -1)]
os.setxattr(p, "system.posix_acl_access", struct.pack("<I", 2) + b"".join(struct.pack("<HHi", *e) for e in entries))
`, source]);
            }
            else
            {
                fs.writeFileSync(source + ":clonefile-fixture", "stream data");
                powershell("$acl = [IO.File]::GetAccessControl($env:STRICT_PATH); $acl.SetAccessRuleProtection($true,$true); [IO.File]::SetAccessControl($env:STRICT_PATH, $acl)", source);
            }

            fs.utimesSync(source, 946684801, 946684805);
            run(process.execPath, [cloneFile, "--clone-strict", source, target]);
            expect(fs.statSync(target).mtimeMs).to.equal(946684805000);
            expect(fs.readFileSync(target, "utf8")).to.equal("strict metadata");
            if (process.platform === "linux")
            {
                run("python3", ["-c", `
import os, sys
source, target = sys.argv[1:]
for name in ["user.clonefile", "system.posix_acl_access"]:
    assert os.getxattr(source, name) == os.getxattr(target, name), name
`, source, target]);
            }
            else
            {
                const sddl = "([IO.File]::GetAccessControl($env:STRICT_PATH)).GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)";
                expect(powershell(sddl, target)).to.equal(powershell(sddl, source));
                expect(fs.readFileSync(target + ":clonefile-fixture", "utf8")).to.equal("stream data");
            }
            const refused = spawnSync(process.execPath, [cloneFile, "--clone-strict", source, target], {encoding: "utf8"});
            expect(refused.status).to.equal(1);
            expect(refused.stderr).to.include("--force");

            if (process.platform === "linux")
            {
                const noPython = spawnSync(process.execPath,
                    [cloneFile, "--clone-strict", source, path.join(folder, "no-python.txt")],
                    {encoding: "utf8", env: {...process.env, PATH: folder}});
                expect(noPython.status).to.equal(1);
                expect(noPython.stderr).to.include("python3");
            }
        }
        finally
        {
            fs.rmSync(folder, {recursive: true, force: true});
        }
    });

    describe("simple command", () =>
    {
        it("should display the correct version", function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} -v`, {silent: false});
            expect(stdout)
                .to.contain(packageJson.version);
        });

        it("should ask to use ", function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} --verbose`, {silent: false});
            expect(stdout)
                .to.contain(`The option "--verbose" is deprecated. Use --silent instead`);
        });

        it("should ask to use force", function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} --overwrite`, {silent: false});
            expect(stdout)
                .to.contain(`The option "--overwrite" is deprecated. Use --force instead`);
        });
    });

    describe("on miscellaneous", () =>
    {
        beforeEach(async function ()
        {
            if (fs.existsSync("output"))
            {
                fs.rmSync("output", {recursive: true});
            }
        });

        it("should fail when no target is passed", function ()
        {
            const {stderr} = shell.exec(`node ${cloneFile} work/file-1.txt`, {silent: false});
            expect(stderr)
                .to.contain(`No detected targets in arguments`);
        });

        it("should fail when only the --source option is given", function ()
        {
            const {stderr} = shell.exec(`node ${cloneFile} --source work/file-1.txt`, {silent: false});
            expect(stderr)
                .to.contain(`No detected targets in arguments`);
        });

        it("should fail when no source is passed", function ()
        {
            const {stderr} = shell.exec(`node ${cloneFile} --target output`, {silent: false});
            expect(stderr)
                .to.contain("Error: No detected source in arguments");
        });

        it("should fail when the source does not exist", function ()
        {
            const {stderr} = shell.exec(`node ${cloneFile} ttt`, {silent: false});
            expect(stderr)
                .to.contain("Error: The source file \"ttt\" does not exist, is inaccessible or is invalid");
        });

        it("should fail when the source does not exist and the target exits", function ()
        {
            const {stderr} = shell.exec(`node ${cloneFile} ttt output/`, {silent: false});
            expect(stderr)
                .to.contain(`Error: The source file "ttt" does not exist, is inaccessible or is invalid`);
        });


    });

    describe("on files", () =>
    {
        beforeEach(async function ()
        {
            if (fs.existsSync("output"))
            {
                fs.rmSync("output", {recursive: true});
            }
        });

        it("should not clone a file into a non-existing directory", async function ()
        {
            const {stderr} = shell.exec(`node ${cloneFile} work/file-1.txt output/dir1/file-2.md`, {silent: false});

            expect(stderr)
                .to.contain("The folder")
                .to.contain("does not exist")
                .to.contain("/output/dir1/")
                .to.contain("Use --recursive option to allow the action");
        });

        it("should clone into non-existing directory with the --force option", async function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} work/file-1.txt output/file-2.md --force`, {silent: false});

            expect(stdout)
                .to.contain("/work/file-1.txt")
                .to.contain("/output/file-2.md")
                .to.contain("1 item cloned");
        });

        it("should not clone a file when the target file already exists", async function ()
        {
            const {stderr} = shell.exec(`node ${cloneFile} work/file-1.txt output/file-2.md`, {silent: false});

            expect(stderr)
                .to.contain("Error: The folder")
                .to.contain("does not exist")
                .to.contain("Use --recursive option to allow the action");
        });

        it("should not clone a file when the target file already exists especially with the overwrite option" +
            " set to false", async function ()
        {
            const {stderr} = shell.exec(`node ${cloneFile} work/file-1.txt output/file-2.md --force false`, {silent: false});

            expect(stderr)
                .to.contain("Error: The folder")
                .to.contain("does not exist")
                .to.contain("Use --recursive option to allow the action");
        });


        it("should tell cloning has succeeded", async function ()
        {
            fs.mkdirSync("output");
            const {stdout} = shell.exec(`node ${cloneFile} work/file-1.txt output/file-3.md`, {silent: false});

            expect(stdout)
                .to.contain("work/file-1.txt")
                .to.contain("output/file-3.md")
                .to.contain("1 item cloned");
        });

        it("should clone a file", async function ()
        {
            fs.mkdirSync("output");
            shell.exec(`node ${cloneFile} work/file-1.txt output/file-3.md`, {silent: false});
            expect(file(`output/file-3.md`)).to.exist;
        });

    });

    describe("on directories", () =>
    {
        beforeEach(async function ()
        {
            if (fs.existsSync("output"))
            {
                fs.rmSync("output", {recursive: true});
            }
        });

        it("should fail to clone files from a directory into an existing file", async function ()
        {
            const {stderr} = shell.exec(`node ${cloneFile} work/my-dir ./output.txt`, {silent: false});

            expect(stderr)
                .to.contain(`"./work/my-dir/my-file1.txt" already exists`)
                .to.contain(`"./work/my-dir/some/more/depth/file-1.txt" already exists`)
                .to.contain(`"./work/my-dir/some/more/depth/file-2.txt" already exists`);
        });

        it(`should display a warning about multiple source to copy themselves to on single file`, async function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} --force work/my-dir ./output.txt`, {silent: false});

            expect(stdout)
                .to.contain("is a single file with 3 more source(s) to copy over this same file");
        });

        it("should fail to clone a directory into a non-existent directory", async function ()
        {
            const {stdout, stderr} = shell.exec(`node ${cloneFile} work/my-dir ./output`, {silent: false});

            expect(stderr)
                .to.contain("The folder")
                .to.contain(" does not exist");

            expect(stdout)
                .to.contain("0 items cloned");
        });

        it("should confirm cloning a directory into another directory", async function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} --force work/my-dir ./output`, {silent: false});

            expect(stdout)
                .to.contain("/work/my-dir/file-1.txt =>")
                .to.contain("/work/my-dir/my-file1.txt =>")
                .to.contain("/work/my-dir/some/more/depth/file-1.txt =>")
                .to.contain("/work/my-dir/some/more/depth/file-2.txt =>")
                .to.contain("4 items cloned");
        });

        it("should clone a directory into another directory and keep the structure", async function ()
        {
            shell.exec(`node ${cloneFile} --force work/my-dir ./output`, {silent: false});

            expect(dir("output")).to.exist;
            expect(dir("output/some")).to.exist;
            expect(dir("output/some/more")).to.exist;
            expect(dir("output/some/more/depth")).to.exist;
            expect(file("output/some/more/depth/file-1.txt")).to.exist;
            expect(file("output/some/more/depth/file-2.txt")).to.exist;
            expect(file("output/file-1.txt")).to.exist;
            expect(file("output/my-file1.txt")).to.exist;
        });

        it("should fail to clone a directory into a file", async function ()
        {
            fs.mkdirSync("output");
            fs.writeFileSync("output/file-2.md", "some data");
            const {stderr} = shell.exec(`node ${cloneFile} work/my-dir output/file-2.md`, {silent: false});

            expect(stderr)
                .to.contain("The destination")
                .to.contain("/output/file-2.md")
                .to.contain("already exists")
                .to.contain("Use --force option to overwrite");
        });


    });

    describe("multiple directories feature", function ()
    {
        beforeEach(async function ()
        {
            if (fs.existsSync("output"))
            {
                fs.rmSync("output", {recursive: true});
            }
        });

        it("should fail to clone a file into multiple directories", function ()
        {
            const {stdout, stderr} = shell.exec(`node ${cloneFile} work/file-1.txt ./output/somewhere1/ ./output/somewhere2/ ./output/somewhere3/`, {silent: false});

            expect(stderr)
                .to.contain("The folder")
                .to.contain("does not exist");

            expect(stdout)
                .to.contain("0 items cloned");
        });

        it("should clone a file into multiple directories with the force option", function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} work/file-1.txt ./output/somewhere1/ ./output/somewhere2/ ./output/somewhere3/ --force`, {silent: false});

            expect(stdout)
                .to.contain("/output/somewhere1/file-1.txt")
                .to.contain("/output/somewhere2/file-1.txt")
                .to.contain("/somewhere3/file-1.txt")
                .to.contain("3 items cloned");
        });

        it("should clone a file into multiple directories and multiple files", function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} work/file-1.txt ./output/file-01.txt ./output/file-02.txt ./output/somewhere1/ ./output/somewhere2/ --force`, {silent: false});

            expect(stdout)
                .to.contain("/output/file-01.txt")
                .to.contain("/output/file-02.txt")
                .to.contain("/output/somewhere1/file-1.txt")
                .to.contain("/output/somewhere2/file-1.txt")
                .to.contain("4 items cloned");
        });


    });

    describe("silent feature", function ()
    {
        beforeEach(async function ()
        {
            if (fs.existsSync("output"))
            {
                fs.rmSync("output", {recursive: true});
            }
        });

        it("should display errors despite the silent option", function ()
        {
            const {stdout, stderr} = shell.exec(`node ${cloneFile} work/file-1.txt ./output/somewhere1/ ./output/somewhere2/ ./output/somewhere3/ --silent`, {silent: false});

            expect(stderr)
                .to.contain("Error: The folder ")
                .to.contain("does not exist")
                .to.contain("/output/somewhere1/")
                .to.contain("/output/somewhere2/")
                .to.contain("/output/somewhere3/");

            expect(stdout).to.be.empty;
        });

        it("should clone a file into multiple directories with the recursive option", function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} work/file-1.txt ./output/somewhere1/ ./output/somewhere2/ ./output/somewhere3/ --recursive --silent`, {silent: false});

            expect(stdout)
                .to.be.empty;

            expect(dir("output")).to.exist;
            expect(dir("output/somewhere1")).to.exist;
            expect(dir("output/somewhere2")).to.exist;
            expect(dir("output/somewhere3")).to.exist;
            expect(file("output/somewhere1/file-1.txt")).to.exist;
            expect(file("output/somewhere2/file-1.txt")).to.exist;
            expect(file("output/somewhere3/file-1.txt")).to.exist;
        });

        it("should clone a file into multiple directories and multiple files", function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} work/file-1.txt ./output/file-01.txt ./output/file-02.txt ./output/somewhere1/ ./output/somewhere2/ --force --silent`, {silent: false});

            expect(stdout)
                .to.be.empty;

            expect(dir("output")).to.exist;
            expect(dir("output/somewhere1")).to.exist;
            expect(dir("output/somewhere2")).to.exist;
            expect(file("output/somewhere1/file-1.txt")).to.exist;
            expect(file("output/somewhere2/file-1.txt")).to.exist;
            expect(file("output/file-01.txt")).to.exist;
            expect(file("output/file-02.txt")).to.exist;

        });

        it("should clone a directory into another directory silently and keep the structure", async function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} work/my-dir ./output --silent --force`, {silent: false});

            expect(stdout)
                .to.be.empty;

            expect(dir("output")).to.exist;
            expect(dir("output/some")).to.exist;
            expect(dir("output/some/more")).to.exist;
            expect(dir("output/some/more/depth")).to.exist;
            expect(file("output/some/more/depth/file-1.txt")).to.exist;
            expect(file("output/some/more/depth/file-2.txt")).to.exist;
            expect(file("output/file-1.txt")).to.exist;
            expect(file("output/my-file1.txt")).to.exist;
        });

    });

    describe("glob patterns with the --sources options", function ()
    {
        beforeEach(async function ()
        {
            if (fs.existsSync("output"))
            {
                fs.rmSync("output", {recursive: true});
            }
        });

        it("should fail to copy all txt in cool-1 to the output directory", function ()
        {
            const {stdout, stderr} = shell.exec(`node ${cloneFile} --sources *.txt output`, {silent: false});

            expect(stdout)
                .to.contain("0 items cloned");

            expect(stderr)
                .to.contain("Error: The folder")
                .to.contain("does not exist");
        });

        it("should copy all txt in work to the output directory", function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} --sources *.txt output --force`, {silent: false});

            expect(stdout)
                .to.contain("/output/output.txt")
                .to.contain("1 item cloned");
        });

        it("should fail to find some txt in the current directory", function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} --sources *.text output`, {silent: false});

            expect(stdout)
                .to.contain(`The pattern "*.text" does not match any file or directory`);
        });

        it("should fail to copy all txt in the work directory to output", function ()
        {
            const {stderr} = shell.exec(`node ${cloneFile} --sources work/cool-1/*.txt output`, {silent: false});

            expect(stderr)
                .to.contain(`Use --recursive option to allow the action`);
        });

        it("should copy all txt in the cool-1 directory to the output directory", function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} --sources work/cool-1/*.txt output --force`, {silent: false});

            expect(stdout)
                .to.contain(`/output/aaa.txt`)
                .to.contain(`/output/bbb.txt`)
                .to.contain(`/output/ccc.txt`)
                .to.contain(`3 items cloned`);
        });

        it("should copy all txt in the cool-1 directory and sub-directories to the output directory", function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} --sources work/cool-1/**/*.txt output --force`, {silent: false});

            expect(stdout)
                .to.contain(`/work/cool-1/aaa.txt`)
                .to.contain(`/work/cool-1/bbb.txt`)
                .to.contain(`/work/cool-1/ccc.txt`)
                .to.contain(`/work/cool-1/stuff/ddd.txt`)
                .to.contain(`/work/cool-1/stuff/eee.txt`)
                .to.contain(`/work/cool-1/stuff/fff.txt`)
                .to.contain(`/work/cool-1/stuff/out/ggg.txt`)
                .to.contain(`/work/cool-1/stuff/out/hhh.txt`)
                .to.contain(`/work/cool-1/stuff/out/iii.txt`)
                .to.contain(`/work/cool-1/stuff/out/there/jjj.txt`)
                .to.contain(`/work/cool-1/stuff/out/there/kkk.txt`)
                .to.contain(`/work/cool-1/stuff/out/there/kkk.txt`)
                .to.contain(`12 items cloned`);
        });

        it("should copy all txt in all cool directories and sub-directories to the output directory", function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} --sources work/cool-1/**/*.txt --sources work/cool-2/**/*.txt --sources work/cool-3/**/*.txt output --force`, {silent: false});

            expect(stdout)
                .to.contain(`The pattern "work/cool-3/**/*.txt" does not match any file or directory`)
                .to.contain(`/work/cool-1/aaa.txt`)
                .to.contain(`/work/cool-1/bbb.txt`)
                .to.contain(`/work/cool-1/ccc.txt`)
                .to.contain(`/work/cool-1/stuff/ddd.txt`)
                .to.contain(`/work/cool-1/stuff/eee.txt`)
                .to.contain(`/work/cool-1/stuff/fff.txt`)
                .to.contain(`/work/cool-1/stuff/out/ggg.txt`)
                .to.contain(`/work/cool-1/stuff/out/hhh.txt`)
                .to.contain(`/work/cool-1/stuff/out/iii.txt`)
                .to.contain(`/work/cool-1/stuff/out/there/jjj.txt`)
                .to.contain(`/work/cool-1/stuff/out/there/kkk.txt`)
                .to.contain(`/work/cool-1/stuff/out/there/kkk.txt`)
                .to.contain(`24 items cloned`);
        });

    });

    describe("with glob patterns (sources) mixed with regular references (source)", function ()
    {
        beforeEach(async function ()
        {
            if (fs.existsSync("output"))
            {
                fs.rmSync("output", {recursive: true});
            }
        });

        it(`should copy all txt in work/cool1 and work/cool2 from a glob and also copy my-dir and the-dir directories to the output directory`, function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} --sources work/cool-1/**/*.txt --sources work/cool-2/*.txt --source work/my-dir --source work/the-dir output --force`, {silent: false});

            expect(stdout)
                .to.contain("/work/cool-1/aaa.txt")
                .to.contain("/work/cool-1/bbb.txt")
                .to.contain("/work/cool-1/ccc.txt")
                .to.contain("/work/cool-1/stuff/ddd.txt")
                .to.contain("/work/cool-1/stuff/eee.txt")
                .to.contain("/work/cool-1/stuff/fff.txt")
                .to.contain("/work/cool-1/stuff/out/ggg.txt")
                .to.contain("/work/cool-1/stuff/out/hhh.txt")
                .to.contain("/work/cool-1/stuff/out/iii.txt")
                .to.contain("/work/cool-1/stuff/out/there/jjj.txt")
                .to.contain("/work/cool-1/stuff/out/there/kkk.txt")
                .to.contain("/work/cool-1/stuff/out/there/lll.txt")
                .to.contain("/work/cool-2/aaa.txt")
                .to.contain("/work/cool-2/bbb.txt")
                .to.contain("/work/cool-2/ccc.txt")
                .to.contain("/work/my-dir/my-file1.txt")
                .to.contain("/work/my-dir/some/more/depth/file-1.txt")
                .to.contain("/work/my-dir/some/more/depth/file-2.txt")
                .to.contain("20 items cloned");
        });

        it("should fail to find some txt in the current directory", function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} --sources *.text output`, {silent: false});

            expect(stdout)
                .to.contain(`The pattern "*.text" does not match any file or directory`);
        });

        it("should fail to copy all txt in the work directory to output", function ()
        {
            const {stderr} = shell.exec(`node ${cloneFile} --sources work/cool-1/*.txt output`, {silent: false});

            expect(stderr)
                .to.contain(`Use --recursive option to allow the action`);
        });

        it("should copy all txt in the cool-1 directory to the output directory", function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} --sources work/cool-1/*.txt output --force`, {silent: false});

            expect(stdout)
                .to.contain(`/output/aaa.txt`)
                .to.contain(`/output/bbb.txt`)
                .to.contain(`/output/ccc.txt`)
                .to.contain(`3 items cloned`);
        });

        it("should copy all txt in the cool-1 directory and sub-directories to the output directory", function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} --sources work/cool-1/**/*.txt output --force`, {silent: false});

            expect(stdout)
                .to.contain(`/work/cool-1/aaa.txt`)
                .to.contain(`/work/cool-1/bbb.txt`)
                .to.contain(`/work/cool-1/ccc.txt`)
                .to.contain(`/work/cool-1/stuff/ddd.txt`)
                .to.contain(`/work/cool-1/stuff/eee.txt`)
                .to.contain(`/work/cool-1/stuff/fff.txt`)
                .to.contain(`/work/cool-1/stuff/out/ggg.txt`)
                .to.contain(`/work/cool-1/stuff/out/hhh.txt`)
                .to.contain(`/work/cool-1/stuff/out/iii.txt`)
                .to.contain(`/work/cool-1/stuff/out/there/jjj.txt`)
                .to.contain(`/work/cool-1/stuff/out/there/kkk.txt`)
                .to.contain(`/work/cool-1/stuff/out/there/kkk.txt`)
                .to.contain(`12 items cloned`);
        });

        it("should copy all txt in all cool directories and sub-directories to the output directory", function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} --sources work/cool-1/**/*.txt --sources work/cool-2/**/*.txt --sources work/cool-3/**/*.txt output --force`, {silent: false});

            expect(stdout)
                .to.contain(`The pattern "work/cool-3/**/*.txt" does not match any file or directory`)
                .to.contain(`/work/cool-1/aaa.txt`)
                .to.contain(`/work/cool-1/bbb.txt`)
                .to.contain(`/work/cool-1/ccc.txt`)
                .to.contain(`/work/cool-1/stuff/ddd.txt`)
                .to.contain(`/work/cool-1/stuff/eee.txt`)
                .to.contain(`/work/cool-1/stuff/fff.txt`)
                .to.contain(`/work/cool-1/stuff/out/ggg.txt`)
                .to.contain(`/work/cool-1/stuff/out/hhh.txt`)
                .to.contain(`/work/cool-1/stuff/out/iii.txt`)
                .to.contain(`/work/cool-1/stuff/out/there/jjj.txt`)
                .to.contain(`/work/cool-1/stuff/out/there/kkk.txt`)
                .to.contain(`/work/cool-1/stuff/out/there/kkk.txt`)
                .to.contain(`24 items cloned`);
        });

    });

    describe("--dry and --list options", function ()
    {
        beforeEach(async function ()
        {
            if (fs.existsSync("output"))
            {
                fs.rmSync("output", {recursive: true});
            }
        });

        it(`should print out all txt in work/cool1 and work/cool2`, function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} --sources work/cool-1/**/*.txt --sources work/cool-2/*.txt --source work/my-dir --source work/the-dir --list-only --force`, {silent: false});

            expect(stdout)
                .to.contain(`"./work/cool-1/aaa.txt"`)
                .to.contain(`"./work/cool-1/bbb.txt",`)
                .to.contain(`"./work/cool-1/ccc.txt",`)
                .to.contain(`"./work/the-dir/file-0.txt"`);
        });

        it(`should print out all txt in work/cool1 and work/cool2`, function ()
        {
            const {stdout} = shell.exec(
                `node ${cloneFile} --sources work/cool-1/**/*.txt --source work/my-dir --source work/the-dir --list --dry --force`, {silent: false});

            expect(stdout)
                .to.contain(`"./work/cool-1/aaa.txt"`)
                .to.contain(`"./work/cool-1/bbb.txt",`)
                .to.contain(`"./work/cool-1/ccc.txt",`)
                .to.contain(`"./work/the-dir/file-0.txt"`);
        });

        it(`should print out all txt in work/cool1 and work/cool2`, function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} --source work/my-dir --source work/the-dir output --dry --force`, {silent: false});

            expect(stdout)
                .to.contain(`/test/output/file-1.txt`)
                .to.contain(`/test/output/my-file1.txt`)
                .to.contain(`/some/more/depth/file-1.txt`)
                .to.contain(`/some/more/depth/file-2.txt`)
                .to.contain(`/test/output/file-0.txt`);
        });

        it(`should print out all txt in work/cool1 and work/my-dir with a progress bar`, function ()
        {
            const {stdout} = shell.exec(`node ${cloneFile} --sources work/cool-1/**/*.txt --source work/my-dir --source work/the-dir --target output --dry --force --progress`, {silent: false});

            expect(stdout)
                .to.contain(`---------------`)
                .to.contain(`17 items cloned`);
        });

    });


});



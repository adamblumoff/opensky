process.on("uncaughtException", (e) => {
  console.error(e);
  process.exitCode = 1;
});
setTimeout(() => {
  console.error("Smoke timeout");
  process.exit(1);
}, 35000).unref();
const { app, BrowserWindow, ipcMain } = require("electron");
const { setTimeout: wait } = require("node:timers/promises");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const dir = fs.mkdtempSync(
  require("node:path").join(require("node:os").tmpdir(), "opensky-test-"),
);
app.setPath("userData", dir);
delete process.env.OPENAI_API_KEY;
delete process.env.AI_GATEWAY_API_KEY;
delete process.env.OPENROUTER_API_KEY;
delete process.env.GEMINI_API_KEY;
delete process.env.HYPRLAND_INSTANCE_SIGNATURE;
require("../app/codex").Server = class {
  async account() {
    return false;
  }
  close() {}
};
const start = performance.now();
require("../app/main");
ipcMain.removeHandler("gatewayModels");
ipcMain.handle("gatewayModels", () => ({
  models: [{ id: "google/vision" }, { id: "openai/gpt-5.4-mini" }],
  speech: false,
}));
ipcMain.removeHandler("localModels");
ipcMain.handle("localModels", (_, id) => ({
  models: id === "studio" ? ["Qwen Local+adapter"] : ["qwen3-vl:4b-instruct"],
  speech: id === "studio",
  error: "",
}));
app
  .whenReady()
  .then(async () => {
    let bar;
    for (let i = 0; i < 200; i++) {
      bar = BrowserWindow.getAllWindows().find(
        (w) => w.webContents.getURL().endsWith("bar.html") && w.isVisible(),
      );
      if (bar) break;
      await wait(50);
    }
    assert(bar, "Command window did not appear");
    const run = (code) => bar.webContents.executeJavaScript(code);
    const check = async (code) => {
      for (let i = 0; i < 160; i++) {
        if (await run(code)) return;
        await wait(25);
      }
      throw Error(
        "Timeout waiting for " +
          code +
          " " +
          (await run("document.body.innerText")),
      );
    };
    assert(bar.isVisible());
    console.log(
      "Visible after initial wait",
      Math.round(performance.now() - start),
      bar.getBounds(),
    );
    await check('!$("settings").hidden && $("provider").value==="api"');
    for (let i = 0; i < 100 && bar.getBounds().height <= 300; i++)
      await wait(50);
    assert(bar.getBounds().height > 300);
    // Skipping connection setup keeps the next launch local and silent.
    await run('$("secondary").click()');
    const reloaded = new Promise((resolve) =>
      bar.webContents.once("did-finish-load", resolve),
    );
    bar.reload();
    await reloaded;
    await check('prefs && !prefs.onboarded && $("settings").hidden && !voice');
    await run('$("gear").click()');
    await check('!$("settings").hidden && $("provider").value==="api"');
    if (process.env.SKY_TEST_IMAGES)
      fs.writeFileSync(
        "/tmp/sky4-connect.png",
        (await bar.webContents.capturePage()).toPNG(),
      );
    await run('$("settings").requestSubmit()');
    await check('$("setupError").textContent.includes("OpenAI API key")');
    await run('$("provider").value="vercel";loadProvider()');
    assert.equal(await run("modelId()"), "openai/gpt-5.4-mini");
    assert.equal(await run("canSpeak()"), false);
    assert.equal(await run('$("localPanel").hidden'), false);
    await run('$("settings").requestSubmit()');
    await check(
      '$("setupError").textContent.includes("Vercel AI Gateway API key")',
    );
    for (const [provider, model, label] of [
      ["gemini", "gemini-4-live", "Google Gemini"],
      ["routerlive", "google/gemini-3.8-live", "OpenRouter"],
    ]) {
      await run(
        `$("autoListen").checked=true;$("provider").value="${provider}";loadProvider()`,
      );
      assert.equal(await run("modelId()"), model);
      assert.equal(await run('$("keyLabel").textContent'), label + " API key");
      assert(
        await run(
          '!$("autoListen").checked && $("notice").textContent.includes("silence")',
        ),
      );
      await run('$("settings").requestSubmit()');
      await check(`$("setupError").textContent.includes("${label} API key")`);
    }
    await run('$("provider").value="api";loadProvider()');
    await run('$("key").value="fake-test";$("settings").requestSubmit()');
    await check('!$("permissionPage").hidden');
    await wait(150);
    if (process.env.SKY_TEST_IMAGES)
      fs.writeFileSync(
        "/tmp/sky4-perms.png",
        (await bar.webContents.capturePage()).toPNG(),
      );
    await run('$("back").click()');
    await check('$("settings").hidden');
    const send = (value) =>
      run(
        'document.getElementById("prompt").value=' +
          JSON.stringify(value) +
          ';document.getElementById("command").requestSubmit()',
      );
    const t = performance.now();
    await send("label Hello");
    await check('document.getElementById("answer").textContent==="Done"');
    console.log(
      "Label dispatch observed within",
      Math.round(performance.now() - t),
      "ms",
    );
    const overlay = BrowserWindow.getAllWindows().find((w) => w !== bar);
    assert.equal(
      await overlay.webContents.executeJavaScript("document.body.innerText"),
      "Hello",
    );
    assert(
      await overlay.webContents.executeJavaScript(`
      [[500,400],[0,0],[1000,1000],[5,998],[995,1]].every(([x,y])=>{
        const el=document.createElement("div");
        el.className="label";
        el.style.left=x/10+"vw";
        el.style.top=y/10+"vh";
        document.body.append(el);
        placeLabel(el,{x,y,text:"Start timer"});
        const label=el.firstChild.getBoundingClientRect();
        const inside=label.left>=7 && label.right<=innerWidth-7 &&
          label.top>=7 && label.bottom<=innerHeight-7;
        const visible=label.bottom<y*innerHeight/1000 ||
          label.top>y*innerHeight/1000;
        el.remove();
        return inside && visible;
      })`),
    );
    const times = [];
    for (let i = 0; i < 20; i++) {
      const begin = performance.now();
      await send("label Test" + i);
      await overlay.webContents.executeJavaScript(`new Promise(resolve=>{
      const check=()=>document.body.innerText==='Test${i}'?resolve():setTimeout(check,1)
      check()
    })`);
      times.push(performance.now() - begin);
    }
    if (process.env.OPENSKY_SAMPLE_TIMES)
      console.log(
        JSON.stringify({ labelMs: times.map((t) => Number(t.toFixed(3))) }),
      );
    times.sort((a, b) => a - b);
    console.log(
      "Warm submit to overlay DOM (20 samples), median",
      ((times[9] + times[10]) / 2).toFixed(1),
      "ms, p95",
      times[18].toFixed(1),
      "ms",
    );
    await send("What is this?");
    await check('!$("settings").hidden && $("prompt").value==="What is this?"');
    for (const id of ["studio", "minicpm", "ollama"]) {
      await run('$("provider").value="' + id + '";loadProvider()');
      await check(
        '!$("localPanel").hidden && $("api").hidden && !$("save").disabled',
      );
      assert.equal(await run("canSpeak()"), id !== "ollama");
      if (id === "studio")
        assert.equal(await run("modelId()"), "Qwen Local+adapter");
      if (id === "minicpm")
        assert.equal(
          await run('$("capability").textContent'),
          "Live audio + video",
        );
    }
    await run('$("settings").requestSubmit();$("settings").requestSubmit()');
    await check('$("settings").hidden');
    assert.equal(
      await run('sky.invoke("settings").then(p=>p.provider)'),
      "ollama",
    );
    assert(!overlay.isVisible());
    console.log("Settings, overlay and offline error passed");
    // Exercise video, downsampling, cropping and recording without capturing the user's desktop.
    bar.hide();
    const proof = await run(`(async()=>{
    navigator.mediaDevices.getDisplayMedia=async()=>{
      const canvas=document.createElement('canvas')
      canvas.width=1920;canvas.height=1080
      const ctx=canvas.getContext('2d')
      const timer=setInterval(()=>ctx.fillRect(0,0,100,100),40)
      setTimeout(()=>clearInterval(timer),2000)
      return canvas.captureStream(24)
    }
    const frame=await media('frame')
    const crop=await media('crop',{x:0,y:0,w:500,h:500})
    const data=await media('record',1)
    release()
    return [frame.slice(0,15),crop.slice(0,14),data.byteLength]
  })()`);
    bar.showInactive();
    assert.equal(proof[0], "data:image/jpeg");
    assert.equal(proof[1], "data:image/png");
    assert(proof[2] > 100);
    // Test launch and teardown with a synthetic microphone and no external provider.
    ipcMain.removeHandler("voice");
    let rate = 24000;
    ipcMain.handle("voice", async () => {
      await run(`(()=>{
        const source=new AudioContext()
        const dest=source.createMediaStreamDestination()
        navigator.mediaDevices.getUserMedia=async()=>dest.stream
      })()`);
      return { capture: false, rate };
    });
    // Persist the opt-in, then reload the actual renderer to test cold initialization.
    await run(
      'sky.invoke("save",{provider:"chatgpt",model:"test-model",preferences:"",autoListen:true})',
    );
    const loaded = new Promise((resolve) =>
      bar.webContents.once("did-finish-load", resolve),
    );
    bar.reload();
    await loaded;
    await check('voice && $("state").textContent==="Listening"');
    await run('$("stop").click()');
    await check("!voice && !stream && !context");
    console.log("Automatic listening with synthetic audio and Stop passed");
    // Exercise both Live sample rates through the actual renderer worklet.
    for (const [provider, sampleRate] of [
      ["gemini", 16000],
      ["routerlive", 24000],
    ]) {
      rate = sampleRate;
      const block = new Promise((resolve) =>
        ipcMain.once("audio", (_, data) => resolve(data.byteLength)),
      );
      await run(`prefs.provider="${provider}";beginVoice()`);
      await check('voice && $("state").textContent==="Sharing mic + screen"');
      assert.equal(await block, (rate / 50) * 2);
      await run('$("stop").click()');
      await check("!voice && !stream && !context");
    }
    console.log("Gemini Live indicators, PCM rates and Stop passed");
    console.log("Synthetic capture, crop and recording passed");
    app.exit(process.exitCode || 0);
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });

// 本地快手词曲上传仿真测试服务器：加载真实 submission-observer.ts + ks-pub 控制逻辑，
// 用 faithful DOM + XHR 上传链路模拟 https://musicbiz.kuaishou.com/#/work/composition/upload。
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.KS_PUB_TEST_PORT || 18944);

const observerBuild = await build({
  entryPoints: [join(root, "src/content/submission-observer.ts")],
  bundle: true,
  write: false,
  format: "iife",
  target: "chrome111",
});
const observerScript = observerBuild.outputFiles[0].text;

const testBuild = await build({
  entryPoints: [join(root, "test/browser-e2e.ts")],
  bundle: true,
  write: false,
  format: "iife",
  target: "chrome111",
});
const testScript = testBuild.outputFiles[0].text;
const contentCss = readFileSync(join(root, "src/content/content.css"), "utf8");

function buildMockHtml(scenario) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>快手音乐开放平台 - E2E Mock (${scenario})</title>
  <link rel="stylesheet" href="/content.css" />
  <style>
    body { font-family: sans-serif; background: #f5f6f8; margin: 0; padding: 24px; color: #222; }
    .composition-item-wrap { max-width: 760px; background: #fff; padding: 24px; border-radius: 8px; }
    .el-form-item { margin-bottom: 18px; }
    .el-form-item__label { display: inline-block; width: 130px; font-weight: 600; }
    .el-input__inner { width: 380px; padding: 6px 10px; border: 1px solid #dcdfe6; border-radius: 4px; }
    .el-radio { margin-right: 16px; cursor: pointer; }
    .el-radio.is-checked { color: #ff5000; font-weight: 700; }
    .file-upload-preview img { width: 102px; height: 102px; object-fit: cover; border-radius: 4px; }
    .el-message { position: fixed; top: 16px; left: 50%; transform: translateX(-50%); padding: 10px 18px; border-radius: 6px; z-index: 99999; background: #eef9f0; border: 1px solid #8fd19e; }
    .el-message--error, .el-message--warning { background: #fff2f0; border-color: #ffccc7; color: #cf1322; }
    .form-footer button { padding: 8px 20px; margin-right: 12px; cursor: pointer; }
  </style>
  <script>${observerScript}</script>
</head>
<body>
  <div id="app">
    <div class="composition-item-wrap">
      <div class="composition-item">
        <div class="music-page">
          <div class="head"><div class="title"><span>词曲上传</span></div></div>
          <form class="el-form">
            <div class="el-form-item" data-field="uploadType">
              <label class="el-form-item__label">选择上传类型</label>
              <div class="el-form-item__content">
                <div class="el-radio-group">
                  <label class="el-radio is-checked" data-type="1"><input type="radio" name="uploadType" value="1" checked />词作品</label>
                  <label class="el-radio" data-type="2"><input type="radio" name="uploadType" value="2" />曲作品</label>
                  <label class="el-radio" data-type="3"><input type="radio" name="uploadType" value="3" />词曲作品</label>
                </div>
              </div>
            </div>

            <div class="el-form-item" data-field="musicName">
              <label class="el-form-item__label">歌曲名称</label>
              <div class="el-form-item__content"><div class="el-input"><input class="el-input__inner" maxlength="30" /></div></div>
            </div>
            <div class="el-form-item" data-field="actor">
              <label class="el-form-item__label">歌手名</label>
              <div class="el-form-item__content"><div class="el-input"><input class="el-input__inner" maxlength="30" /></div></div>
            </div>
            <div class="el-form-item" data-field="lyricist">
              <label class="el-form-item__label">词作者</label>
              <div class="el-form-item__content"><div class="el-input"><input class="el-input__inner" maxlength="30" /></div></div>
            </div>
            <div class="el-form-item" data-field="composer">
              <label class="el-form-item__label">曲作者</label>
              <div class="el-form-item__content"><div class="el-input"><input class="el-input__inner" maxlength="30" /></div></div>
            </div>
            <div class="el-form-item" data-field="audiovisualOwner">
              <label class="el-form-item__label">录音录像创作者</label>
              <div class="el-form-item__content"><div class="el-input"><input class="el-input__inner" maxlength="30" /></div></div>
            </div>

            <div class="el-form-item" data-field="screenshot">
              <label class="el-form-item__label">播放器截图</label>
              <div class="el-form-item__content">
                <div class="file-upload show-add-icon">
                  <div class="ks-image-slots"></div>
                  <input type="file" class="el-upload__input" accept=".jpg, .jpeg, .png, .svg" />
                </div>
              </div>
            </div>

            <div class="el-form-item" data-field="audio">
              <label class="el-form-item__label">音频</label>
              <div class="el-form-item__content">
                <div class="music-uploader">
                  <div class="ks-audio-slots"></div>
                  <input type="file" class="el-upload__input" accept=".mp3, .wav" />
                </div>
              </div>
            </div>

            <div class="el-form-item" data-field="sheetMusic">
              <label class="el-form-item__label">曲谱</label>
              <div class="el-form-item__content">
                <div class="file-upload">
                  <input type="file" class="el-upload__input" accept=".jpg, .jpeg, .png, .pdf" />
                </div>
              </div>
            </div>

            <div class="el-form-item" data-field="lyric">
              <label class="el-form-item__label">歌词文件</label>
              <div class="el-form-item__content">
                <div class="file-upload">
                  <div class="ks-lyric-slots"></div>
                  <input type="file" class="el-upload__input" />
                </div>
              </div>
            </div>

            <div class="el-form-item" data-field="rights">
              <label class="el-form-item__label">权利证明</label>
              <div class="el-form-item__content">
                <div class="file-upload">
                  <input type="file" class="el-upload__input" accept=".jpg, .jpeg, .png, .pdf" />
                </div>
              </div>
            </div>

            <div class="form-footer">
              <div class="submit-btn">
                <button type="button" id="btn-continue">继续上传</button>
                <button type="button" id="btn-save-list">保存至作品列表</button>
              </div>
            </div>
          </form>
        </div>
      </div>
    </div>
  </div>

  <script>
    (function () {
      const state = {
        uploadType: 1,
        musicName: "",
        actor: "",
        lyricist: "",
        composer: "",
        audiovisualOwner: "",
        thirdPartyPlayerScreenshotsKey: [],
        musicKey: [],
        lyricKey: "",
        sheetMusicKey: "",
        rightFileKeys: [],
      };

      function showToast(kind, text) {
        const div = document.createElement("div");
        div.className = "el-message el-message--" + kind;
        div.textContent = text;
        document.body.appendChild(div);
        setTimeout(() => div.remove(), 2500);
      }

      function xhrPostJson(url, body) {
        return new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open("POST", url, true);
          xhr.setRequestHeader("Content-Type", "application/json");
          xhr.responseType = "json";
          xhr.onload = () => resolve(xhr.response);
          xhr.onerror = () => reject(new Error("网络错误"));
          xhr.send(JSON.stringify(body));
        });
      }

      function xhrPostForm(url, formData) {
        return new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open("POST", url, true);
          xhr.responseType = "json";
          xhr.onload = () => resolve(xhr.response);
          xhr.onerror = () => reject(new Error("网络错误"));
          xhr.send(formData);
        });
      }

      const form = document.querySelector("form.el-form");

      for (const radio of form.querySelectorAll("label.el-radio")) {
        radio.addEventListener("click", () => {
          for (const r of form.querySelectorAll("label.el-radio")) {
            r.classList.remove("is-checked");
            const inp = r.querySelector("input");
            if (inp) inp.checked = false;
          }
          radio.classList.add("is-checked");
          const inp = radio.querySelector("input");
          if (inp) inp.checked = true;
          state.uploadType = Number(radio.dataset.type || 1);
        });
      }

      const bindText = (field, key) => {
        const inp = form.querySelector('[data-field="' + field + '"] input');
        inp.addEventListener("input", () => { state[key] = inp.value; });
        inp.addEventListener("change", () => { state[key] = inp.value; });
      };
      bindText("musicName", "musicName");
      bindText("actor", "actor");
      bindText("lyricist", "lyricist");
      bindText("composer", "composer");
      bindText("audiovisualOwner", "audiovisualOwner");

      // 曲谱 / 权利证明埋点：插件不得触碰
      form.querySelector('[data-field="sheetMusic"] input').addEventListener("change", () => {
        fetch("/__e2e/touched?field=sheetMusic", { method: "POST" });
      });
      form.querySelector('[data-field="rights"] input').addEventListener("change", () => {
        fetch("/__e2e/touched?field=rights", { method: "POST" });
      });

      // 播放器截图
      const shotWrap = form.querySelector('[data-field="screenshot"] .file-upload');
      const shotSlots = shotWrap.querySelector(".ks-image-slots");
      shotWrap.querySelector("input").addEventListener("change", async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const url = URL.createObjectURL(file);
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
        if (img.width < 640 || img.height < 640 || img.width !== img.height) {
          showToast("warning", file.name + "文件尺寸不符合要求，请重新上传");
          return;
        }
        shotWrap.classList.remove("show-add-icon");
        shotSlots.innerHTML = '<div class="file-upload-preview square"><img src="' + url + '" /><div class="progress">50%</div></div>';
        const fd = new FormData();
        fd.append("file", file);
        const res = await xhrPostForm("/rest/kd/music/business/authorization/upload/image", fd);
        if (res && res.result === 1) {
          shotSlots.querySelector(".progress")?.remove();
          state.thirdPartyPlayerScreenshotsKey = [res.fileKey];
        } else {
          shotSlots.innerHTML = "";
          shotWrap.classList.add("show-add-icon");
          showToast("error", (res && res.error_msg) || "图片上传失败");
        }
      });

      // 音频四步分片上传
      const audioWrap = form.querySelector('[data-field="audio"] .music-uploader');
      const audioSlots = audioWrap.querySelector(".ks-audio-slots");
      audioWrap.querySelector("input").addEventListener("change", async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        audioWrap.classList.add("no-more");
        audioSlots.innerHTML = '<div class="audio-uploaditem"><div class="audio-uploaditem-audio"><audio controls></audio></div><div class="progress" aria-valuenow="25">25%</div></div>';
        try {
          const fk = await xhrPostJson("/rest/kd/music/business/authorization/upload/fileKey", { fileSize: file.size, fileName: file.name });
          if (!fk || fk.result !== 1) throw new Error((fk && fk.error_msg) || "fileKey失败");
          const fd = new FormData();
          fd.append("partFile", file);
          const part = await xhrPostForm("/rest/kd/music/business/authorization/upload/partFile?partIndex=0&fileKey=" + encodeURIComponent(fk.fileKey), fd);
          if (!part || part.result !== 1) throw new Error((part && part.error_msg) || "partFile失败");
          const fin = await xhrPostJson("/rest/kd/music/business/authorization/upload/partUploadFinish", { fileKey: fk.fileKey, bizType: "uploadSong" });
          if (!fin || fin.result !== 1) throw new Error((fin && fin.error_msg) || "finish失败");
          const chk = await xhrPostJson("/rest/kd/music/business/authorization/upload/audio/check", { fileKey: fk.fileKey });
          if (!chk || chk.result !== 1) throw new Error((chk && chk.error_msg) || "audio check失败");
          audioSlots.querySelector(".progress")?.remove();
          audioSlots.querySelector("audio").setAttribute("src", URL.createObjectURL(file));
          state.musicKey = [fk.fileKey];
          showToast("success", file.name + "上传成功");
        } catch (err) {
          audioSlots.querySelector(".progress")?.remove();
          showToast("error", "因" + err.message + "，" + file.name + "上传失败");
        }
      });

      // 歌词文件
      const lyricWrap = form.querySelector('[data-field="lyric"] .file-upload');
      const lyricSlots = lyricWrap.querySelector(".ks-lyric-slots");
      lyricWrap.querySelector("input").addEventListener("change", async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        lyricSlots.innerHTML = '<div class="file-upload-preview"><div class="file-upload-preview-name"><i class="el-icon-document"></i>' + file.name + '<div class="file-upload-preview-name-progress">50%</div></div></div>';
        const fd = new FormData();
        fd.append("file", file);
        const res = await xhrPostForm("/rest/kd/music/business/authorization/upload/lyric", fd);
        if (res && res.result === 1) {
          lyricWrap.classList.add("no-more");
          lyricSlots.querySelector(".file-upload-preview-name-progress")?.remove();
          state.lyricKey = res.fileKey;
          showToast("success", file.name + "上传成功");
        } else {
          lyricSlots.querySelector(".file-upload-preview-name")?.classList.add("error");
          showToast("error", (res && res.error_msg) || "歌词上传失败");
        }
      });

      function resetForm() {
        state.uploadType = 1;
        state.musicName = "";
        state.actor = "";
        state.lyricist = "";
        state.composer = "";
        state.audiovisualOwner = "";
        state.thirdPartyPlayerScreenshotsKey = [];
        state.musicKey = [];
        state.lyricKey = "";
        for (const inp of form.querySelectorAll("input.el-input__inner")) inp.value = "";
        for (const r of form.querySelectorAll("label.el-radio")) {
          const isFirst = r.dataset.type === "1";
          r.classList.toggle("is-checked", isFirst);
          const inp = r.querySelector("input");
          if (inp) inp.checked = isFirst;
        }
        shotWrap.classList.add("show-add-icon");
        shotSlots.innerHTML = "";
        audioWrap.classList.remove("no-more");
        audioSlots.innerHTML = "";
        lyricWrap.classList.remove("no-more");
        lyricSlots.innerHTML = "";
      }

      async function handleSubmit(continueUpload) {
        const payload = {
          uploadType: state.uploadType,
          musicName: state.musicName,
          actor: state.actor,
          lyricist: state.lyricist,
          composer: state.composer,
          audiovisualOwner: state.audiovisualOwner,
          thirdPartyPlayerScreenshotsKey: state.thirdPartyPlayerScreenshotsKey[0] || "",
          musicKey: state.musicKey[0] || "",
          lyricKey: state.lyricKey,
          sheetMusicKey: "",
          rightFileKeys: [],
        };
        const res = await xhrPostJson("/rest/kd/music/business/authorization/composition/uploadMusicComposition", payload);
        if (res && res.result === 1) {
          showToast("success", "操作成功");
          resetForm();
          if (!continueUpload) location.hash = "#/work/composition/list";
        } else {
          const msg = (res && res.error_msg) || "提交失败";
          if (/已上传过|已存在|请勿重复|重复上传/.test(msg)) {
            const wrap = document.createElement("div");
            wrap.className = "el-message-box__wrapper";
            wrap.innerHTML = '<div class="el-message-box"><div class="el-message-box__header">出错了</div><div class="el-message-box__content"><div class="el-message-box__message"></div></div><div class="el-message-box__btns"><button type="button" class="el-button el-button--primary"><span>确定</span></button></div></div>';
            wrap.querySelector(".el-message-box__message").textContent = msg;
            wrap.querySelector("button").addEventListener("click", () => { fetch("/__e2e/touched?field=dupModalConfirm", { method: "POST", keepalive: true }); wrap.remove(); });
            document.body.appendChild(wrap);
          } else {
            showToast("error", msg);
          }
        }
      }

      document.getElementById("btn-continue").addEventListener("click", () => void handleSubmit(true));
      document.getElementById("btn-save-list").addEventListener("click", () => void handleSubmit(false));
    })();
  </script>
  <script src="/test.js?scenario=${encodeURIComponent(scenario)}" defer></script>
</body>
</html>`;
}

let activeScenario = "auto-batch";
let submissions = [];
let touched = { sheetMusic: false, rights: false, dupModalConfirm: false };
let seq = 0;

function resetServerState(scenario) {
  activeScenario = scenario;
  submissions = [];
  touched = { sheetMusic: false, rights: false, dupModalConfirm: false };
  seq = 0;
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
  });
}

function drainBody(req) {
  return new Promise((resolve) => {
    req.on("data", () => {});
    req.on("end", resolve);
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
  if (url.pathname === "/favicon.ico") {
    res.statusCode = 204;
    res.end();
    return;
  }
  if (url.pathname === "/content.css") {
    res.setHeader("Content-Type", "text/css; charset=utf-8");
    res.end(contentCss);
    return;
  }
  if (url.pathname === "/test.js") {
    res.setHeader("Content-Type", "text/javascript; charset=utf-8");
    res.end(testScript);
    return;
  }
  if (url.pathname === "/__e2e/reset" && req.method === "POST") {
    const scenario = url.searchParams.get("scenario") || "auto-batch";
    resetServerState(scenario);
    res.end("ok");
    return;
  }
  if (url.pathname === "/__e2e/state") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ scenario: activeScenario, submissions, touched }));
    return;
  }
  if (url.pathname === "/__e2e/touched" && req.method === "POST") {
    const field = url.searchParams.get("field");
    if (field === "sheetMusic") touched.sheetMusic = true;
    if (field === "rights") touched.rights = true;
    if (field === "dupModalConfirm") touched.dupModalConfirm = true;
    res.end("ok");
    return;
  }
  if (req.method === "POST" && url.pathname === "/rest/kd/music/business/authorization/upload/image") {
    await drainBody(req);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ result: 1, fileKey: `img_${++seq}` }));
    return;
  }
  if (req.method === "POST" && url.pathname === "/rest/kd/music/business/authorization/upload/lyric") {
    await drainBody(req);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ result: 1, fileKey: `lyr_${++seq}` }));
    return;
  }
  if (req.method === "POST" && url.pathname === "/rest/kd/music/business/authorization/upload/fileKey") {
    await readJsonBody(req);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ result: 1, fileKey: `aud_${++seq}`, maxPartSize: 1048576, parallelNum: 2 }));
    return;
  }
  if (req.method === "POST" && url.pathname === "/rest/kd/music/business/authorization/upload/partFile") {
    await drainBody(req);
    await new Promise((r) => setTimeout(r, activeScenario === "dual-zone-and-window" ? 4 : 120));
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ result: 1 }));
    return;
  }
  if (req.method === "POST" && url.pathname === "/rest/kd/music/business/authorization/upload/partUploadFinish") {
    await readJsonBody(req);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ result: 1 }));
    return;
  }
  if (req.method === "POST" && url.pathname === "/rest/kd/music/business/authorization/upload/audio/check") {
    await readJsonBody(req);
    res.setHeader("Content-Type", "application/json");
    if (activeScenario === "audio-fail") {
      res.end(JSON.stringify({ result: 0, error_msg: "音频检测不通过：码率过低" }));
      return;
    }
    res.end(JSON.stringify({ result: 1 }));
    return;
  }
  if (req.method === "POST" && url.pathname === "/rest/kd/music/business/authorization/composition/uploadMusicComposition") {
    const body = await readJsonBody(req);
    res.setHeader("Content-Type", "application/json");
    if (activeScenario === "duplicate-skip" && body.musicName === "一抹春妆赴春光") {
      res.end(JSON.stringify({ result: 30021, error_msg: "您已上传过此作品请于修改原作品信息后重新提交即可" }));
      return;
    }
    submissions.push(body);
    res.end(JSON.stringify({ result: 1 }));
    return;
  }

  if (url.pathname !== "/") {
    res.statusCode = 404;
    res.end("Not Found");
    return;
  }
  const scenario = url.searchParams.get("scenario") || "auto-batch";
  if (url.searchParams.get("fresh") === "1" || activeScenario !== scenario) {
    resetServerState(scenario);
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(buildMockHtml(scenario));
});

server.listen(port, "127.0.0.1", () => {
  console.log(`ks-pub E2E server listening on http://127.0.0.1:${port}/`);
});

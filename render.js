const os = require('os');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');
const ffmpegPath = require('ffmpeg-static');

const MIME_TYPES = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.wav': 'audio/wav',
};

function parseArgs() {
  const args = process.argv.slice(2);
  let story = 'story_01';
  let ratio = 'all';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--story' && args[i + 1]) story = args[++i];
    else if (args[i] === '--ratio' && args[i + 1]) ratio = args[++i];
  }
  return { story, ratio };
}

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const cleanUrl = (req.url || '/').split('?')[0];
      const filePath = path.join(rootDir, cleanUrl === '/' ? 'visual_engine/index.html' : cleanUrl);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath);
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}/visual_engine/index.html` });
    });
  });
}

async function renderFormat({ browser, url, storyData, subtitlesData, lipSyncData, audioPath, outputPath, width, height, aspectRatio, fps = 30 }) {
  console.log(`\nRendering ${aspectRatio} (${width}x${height}) -> ${outputPath}`);
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  await page.goto(url, { waitUntil: 'networkidle0' });

  await page.evaluate(
    (story, subs, aspect, lipSync) => {
      window.setupScene(story, subs, aspect, lipSync);
    },
    storyData,
    subtitlesData,
    aspectRatio,
    lipSyncData
  );

  const totalFrames = Math.ceil(subtitlesData.duration * fps);
  console.log(`Total frames to render: ${totalFrames} (${subtitlesData.duration}s @ ${fps}fps)`);

  const ffmpegArgs = [
    '-y',
    '-f', 'image2pipe',
    '-vcodec', 'png',
    '-r', String(fps),
    '-i', '-',
    '-i', audioPath,
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-preset', 'fast',
    '-crf', '20',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-shortest',
    outputPath,
  ];

  const ffmpeg = spawn(ffmpegPath, ffmpegArgs, { stdio: ['pipe', 'inherit', 'inherit'] });

  const ffmpegExit = new Promise((resolve, reject) => {
    ffmpeg.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg exited with code ${code}`));
    });
  });

  for (let frame = 0; frame < totalFrames; frame++) {
    await page.evaluate((f, r) => window.renderFrame(f, r), frame, fps);
    const pngBuffer = await page.screenshot({ type: 'png' });
    const canWrite = ffmpeg.stdin.write(pngBuffer);
    if (!canWrite) {
      await new Promise((resolve) => ffmpeg.stdin.once('drain', resolve));
    }
    if (frame % 60 === 0 || frame === totalFrames - 1) {
      console.log(`  [${aspectRatio}] Frame ${frame + 1}/${totalFrames}`);
    }
  }

  ffmpeg.stdin.end();
  await ffmpegExit;
  await page.close();
  console.log(`Finished ${outputPath}`);
}

async function main() {
  const { story, ratio } = parseArgs();
  const rootDir = __dirname;
  const storyDir = path.join(rootDir, 'stories', story);
  const outputDir = path.join(storyDir, 'output');

  const storyData = JSON.parse(fs.readFileSync(path.join(storyDir, 'script.json'), 'utf-8'));
  const subtitlesData = JSON.parse(fs.readFileSync(path.join(outputDir, 'subtitles.json'), 'utf-8'));
  const lipSyncPath = path.join(outputDir, 'lip_sync.json');
  const lipSyncData = fs.existsSync(lipSyncPath) ? JSON.parse(fs.readFileSync(lipSyncPath, 'utf-8')) : [];
  const audioPath = path.join(outputDir, 'master_audio.wav');

  const browserCandidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  const executablePath = browserCandidates.find((p) => fs.existsSync(p));
  if (!executablePath) {
    throw new Error('No system Chrome or Edge executable found.');
  }
  console.log(`Using browser: ${executablePath}`);

  const { server, url } = await startStaticServer(rootDir);
  const browser = await puppeteer.launch({
    headless: 'new',
    executablePath,
    userDataDir: path.join(os.tmpdir(), `yt_video_chrome_${Date.now()}`),
    protocolTimeout: 120000,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--use-gl=angle', '--use-angle=swiftshader'],
  });

  try {
    const allFormats = [
      { aspectRatio: '16:9', width: 1920, height: 1080, filename: 'final_16x9.mp4' },
      { aspectRatio: '9:16', width: 1080, height: 1920, filename: 'final_9x16.mp4' },
      { aspectRatio: '1:1', width: 1080, height: 1080, filename: 'final_1x1.mp4' },
    ];
    const formats = ratio === 'all' ? allFormats : allFormats.filter((f) => f.aspectRatio === ratio);

    for (const fmt of formats) {
      await renderFormat({
        browser,
        url,
        storyData,
        subtitlesData,
        lipSyncData,
        audioPath,
        outputPath: path.join(outputDir, fmt.filename),
        width: fmt.width,
        height: fmt.height,
        aspectRatio: fmt.aspectRatio,
        fps: 30,
      });
    }
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

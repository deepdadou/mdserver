#!/usr/bin/env node

const express = require('express');
const { WebSocketServer } = require('ws');
const chokidar = require('chokidar');
const open = require('open');
const { marked } = require('marked');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { Command } = require('commander');

const program = new Command();

program
  .name('mdserver')
  .description('Local Markdown preview server with live reload')
  .version('1.0.0');

program
  .command('start [file]')
  .description('Start the Markdown preview server')
  .action(async (file) => {
    await startServer(file);
  });

program
  .command('open')
  .description('Open the preview in browser')
  .action(() => {
    open(`http://localhost:${PORT}`);
  });

program
  .command('watch [file]')
  .description('Watch a Markdown file and auto-reload')
  .action(async (file) => {
    if (!file) {
      console.error('Please specify a file to watch');
      process.exit(1);
    }
    await startServer(file);
  });

// Default: start server
if (process.argv.length === 2) {
  process.argv.push('start');
}

let PORT = 3000;
let currentFile = null;
let wss = null;

function getHTML(content, filePath) {
  const html = marked(content);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${filePath ? path.basename(filePath) : 'Markdown Preview'}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
      line-height: 1.6;
      color: #333;
      background: #f5f5f5;
      padding: 40px 20px;
    }
    .container {
      max-width: 900px;
      margin: 0 auto;
      background: white;
      padding: 60px;
      border-radius: 8px;
      box-shadow: 0 2px 10px rgba(0,0,0,0.1);
    }
    h1, h2, h3, h4, h5, h6 {
      margin-top: 1.5em;
      margin-bottom: 0.5em;
      color: #222;
    }
    h1 { font-size: 2em; border-bottom: 2px solid #eee; padding-bottom: 0.3em; }
    h2 { font-size: 1.5em; border-bottom: 1px solid #eee; padding-bottom: 0.3em; }
    p { margin: 1em 0; }
    code {
      background: #f4f4f4;
      padding: 2px 6px;
      border-radius: 3px;
      font-family: 'SF Mono', Consolas, monospace;
      font-size: 0.9em;
    }
    pre {
      background: #1e1e1e;
      color: #d4d4d4;
      padding: 20px;
      border-radius: 6px;
      overflow-x: auto;
      margin: 1em 0;
    }
    pre code {
      background: none;
      padding: 0;
      color: inherit;
    }
    blockquote {
      border-left: 4px solid #ddd;
      padding-left: 20px;
      margin: 1em 0;
      color: #666;
    }
    a { color: #0066cc; }
    img { max-width: 100%; border-radius: 4px; }
    table { border-collapse: collapse; width: 100%; margin: 1em 0; }
    th, td { border: 1px solid #ddd; padding: 10px; text-align: left; }
    th { background: #f5f5f5; }
    ul, ol { margin: 1em 0; padding-left: 2em; }
    li { margin: 0.3em 0; }
    .toolbar {
      position: fixed;
      top: 20px;
      right: 20px;
      display: flex;
      gap: 10px;
    }
    .toolbar button {
      background: #0066cc;
      color: white;
      border: none;
      padding: 10px 20px;
      border-radius: 6px;
      cursor: pointer;
      font-size: 14px;
    }
    .toolbar button:hover { background: #0055aa; }
    .file-info {
      position: fixed;
      top: 20px;
      left: 20px;
      background: white;
      padding: 10px 20px;
      border-radius: 6px;
      box-shadow: 0 2px 10px rgba(0,0,0,0.1);
      font-size: 14px;
      color: #666;
    }
    .connected { color: #4caf50; }
  </style>
</head>
<body>
  <div class="file-info">📄 <span id="filename">${filePath ? path.basename(filePath) : 'No file'}</span></div>
  <div class="toolbar">
    <button onclick="refreshPreview()">🔄 Refresh</button>
    <button onclick="openFile()">📂 Open File</button>
  </div>
  <div class="container">
    ${html}
  </div>
  <script>
    let ws;
    let reconnectTimer;
    
    function connect() {
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(protocol + '//' + location.host);
      
      ws.onopen = () => {
        console.log('Connected to mdserver');
        document.getElementById('filename').innerHTML = '📄 ' + (window.currentFile || 'No file') + ' <span class="connected">●</span>';
      };
      
      ws.onmessage = (event) => {
        const data = JSON.parse(event.data);
        if (data.type === 'reload') {
          location.reload();
        } else if (data.type === 'content') {
          document.getElementById('filename').textContent = data.filename || 'No file';
          window.currentFile = data.filename;
        }
      };
      
      ws.onclose = () => {
        console.log('Disconnected, reconnecting...');
        reconnectTimer = setTimeout(connect, 1000);
      };
    }
    
    function refreshPreview() {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'refresh' }));
      }
      location.reload();
    }
    
    function openFile() {
      const path = prompt('Enter the path to a Markdown file:');
      if (path) {
        fetch('/open?file=' + encodeURIComponent(path));
      }
    }
    
    connect();
  </script>
</body>
</html>`;
}

async function startServer(file) {
  const app = express();
  const server = http.createServer(app);
  
  // WebSocket server
  wss = new WebSocketServer({ server });
  
  wss.on('connection', (ws) => {
    console.log('Client connected');
    if (currentFile) {
      ws.send(JSON.stringify({ type: 'content', filename: path.basename(currentFile) }));
    }
  });
  
  // Broadcast to all clients
  function broadcast(data) {
    wss.clients.forEach(client => {
      if (client.readyState === 1) { // OPEN
        client.send(JSON.stringify(data));
      }
    });
  }
  
  // Serve root
  app.get('/', (req, res) => {
    if (currentFile && fs.existsSync(currentFile)) {
      const content = fs.readFileSync(currentFile, 'utf8');
      res.send(getHTML(content, currentFile));
    } else {
      res.send(getHTML('# Welcome to mdserver\n\nUse `mdserver start <file.md>` to preview a Markdown file.', null));
    }
  });
  
  // Serve specific file
  app.get('/file', (req, res) => {
    const filePath = req.query.path;
    if (filePath && fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, 'utf8');
      res.send(getHTML(content, filePath));
    } else {
      res.status(404).send('File not found');
    }
  });
  
  // Open file endpoint
  app.get('/open', async (req, res) => {
    const filePath = req.query.file;
    if (filePath && fs.existsSync(filePath)) {
      currentFile = filePath;
      const content = fs.readFileSync(filePath, 'utf8');
      broadcast({ type: 'content', filename: path.basename(filePath) });
      res.send(getHTML(content, filePath));
    } else {
      res.status(404).send('File not found');
    }
  });
  
  // Start server
  server.listen(PORT, async () => {
    console.log(`\n🖥️  mdserver running at http://localhost:${PORT}\n`);
    
    // Auto open browser
    await open(`http://localhost:${PORT}`);
    
    // Start file watcher if provided
    if (file) {
      currentFile = path.resolve(file);
      console.log(`📄 Watching: ${currentFile}\n`);
      watchFile(currentFile);
    }
  });
  
  // File watcher
  function watchFile(filePath) {
    const watcher = chokidar.watch(filePath, { persistent: true });
    
    watcher.on('change', (path) => {
      console.log(`🔄 File changed: ${path.basename(filePath)}`);
      broadcast({ type: 'reload' });
    });
    
    watcher.on('error', (error) => {
      console.error('Watcher error:', error);
    });
  }
  
  // Handle graceful shutdown
  process.on('SIGINT', () => {
    console.log('\n👋 Shutting down mdserver...');
    wss.close();
    server.close();
    process.exit(0);
  });
}

program.parse(process.argv);

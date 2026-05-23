const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');
const config = require('./config');

async function loadCookies(page, cookieFilePath) {
  const resolvedPath = path.resolve(cookieFilePath);
  if (!fs.existsSync(resolvedPath)) {
    console.log(`Cookie file not found: ${resolvedPath}`);
    return false;
  }

  try {
    const cookiesJson = fs.readFileSync(resolvedPath, 'utf8');
    const cookies = JSON.parse(cookiesJson);

    if (!Array.isArray(cookies)) {
      console.error('Cookie file must contain an array of cookies');
      return false;
    }

    await page.setCookie(...cookies);
    console.log(`Successfully loaded ${cookies.length} cookies`);
    return true;
  } catch (error) {
    console.error('Error loading cookies:', error.message);
    return false;
  }
}

async function collectPerformanceMetrics(url) {
  const browser = await puppeteer.launch(config.puppeteer);
  const page = await browser.newPage();

  await page.setViewport(config.viewport);

  if (config.cookieFile) {
    await loadCookies(page, config.cookieFile);
  }

  const client = await page.target().createCDPSession();
  await client.send('Performance.enable');

  let firstContentfulPaint = 0;

  page.on('load', async () => {
    const performanceMetrics = await client.send('Performance.getMetrics');
    const metric = performanceMetrics.metrics.find(m => m.name === 'FirstContentfulPaint');
    if (metric) {
      firstContentfulPaint = metric.value * 1000;
    }
  });

  const navigationResponse = await page.goto(url, {
    waitUntil: config.waitUntil,
    timeout: config.puppeteer.timeout
  });

  const timing = await page.evaluate(() => {
    const navigation = performance.getEntriesByType('navigation')[0];
    const paintEntries = performance.getEntriesByType('paint');
    
    const fcpEntry = paintEntries.find(entry => entry.name === 'first-contentful-paint');
    
    return {
      domContentLoadedEventStart: navigation.domContentLoadedEventStart,
      domContentLoadedEventEnd: navigation.domContentLoadedEventEnd,
      loadEventStart: navigation.loadEventStart,
      loadEventEnd: navigation.loadEventEnd,
      domInteractive: navigation.domInteractive,
      domComplete: navigation.domComplete,
      requestStart: navigation.requestStart,
      responseStart: navigation.responseStart,
      responseEnd: navigation.responseEnd,
      firstContentfulPaint: fcpEntry ? fcpEntry.startTime : 0,
      firstPaint: paintEntries.find(e => e.name === 'first-paint')?.startTime || 0
    };
  });

  const cdpMetrics = await client.send('Performance.getMetrics');
  const metricsMap = {};
  cdpMetrics.metrics.forEach(metric => {
    metricsMap[metric.name] = metric.value;
  });

  const metrics = {
    url: url,
    timestamp: new Date().toISOString(),
    statusCode: navigationResponse.status(),
    timing: {
      domContentLoaded: timing.domContentLoadedEventEnd - timing.requestStart,
      load: timing.loadEventEnd - timing.requestStart,
      firstContentfulPaint: Math.max(timing.firstContentfulPaint, firstContentfulPaint),
      firstPaint: timing.firstPaint,
      domInteractive: timing.domInteractive - timing.requestStart,
      domComplete: timing.domComplete - timing.requestStart,
      responseTime: timing.responseStart - timing.requestStart
    },
    rawNavigationTiming: {
      domContentLoadedEventStart: timing.domContentLoadedEventStart,
      domContentLoadedEventEnd: timing.domContentLoadedEventEnd,
      loadEventStart: timing.loadEventStart,
      loadEventEnd: timing.loadEventEnd,
      domInteractive: timing.domInteractive,
      domComplete: timing.domComplete,
      requestStart: timing.requestStart,
      responseStart: timing.responseStart,
      responseEnd: timing.responseEnd
    },
    cdpMetrics: {
      Timestamp: metricsMap.Timestamp,
      Documents: metricsMap.Documents,
      Frames: metricsMap.Frames,
      JSEventListeners: metricsMap.JSEventListeners,
      Nodes: metricsMap.Nodes,
      LayoutCount: metricsMap.LayoutCount,
      RecalcStyleCount: metricsMap.RecalcStyleCount,
      LayoutDuration: metricsMap.LayoutDuration,
      RecalcStyleDuration: metricsMap.RecalcStyleDuration,
      ScriptDuration: metricsMap.ScriptDuration,
      TaskDuration: metricsMap.TaskDuration,
      JSHeapUsedSize: metricsMap.JSHeapUsedSize,
      JSHeapTotalSize: metricsMap.JSHeapTotalSize
    }
  };

  await client.detach();
  await browser.close();

  return metrics;
}

function generateComparisonReport(metricsA, metricsB, labelA = 'Version A', labelB = 'Version B') {
  const timingKeys = [
    { key: 'responseTime', label: 'Response Time' },
    { key: 'domContentLoaded', label: 'DOM Content Loaded' },
    { key: 'firstPaint', label: 'First Paint' },
    { key: 'firstContentfulPaint', label: 'First Contentful Paint (FCP)' },
    { key: 'domInteractive', label: 'DOM Interactive' },
    { key: 'domComplete', label: 'DOM Complete' },
    { key: 'load', label: 'Load Event' }
  ];

  const cdpKeys = [
    { key: 'LayoutCount', label: 'Layout Count', format: 'int' },
    { key: 'RecalcStyleCount', label: 'Recalc Style Count', format: 'int' },
    { key: 'ScriptDuration', label: 'Script Duration', format: 'ms', multiplier: 1000 },
    { key: 'LayoutDuration', label: 'Layout Duration', format: 'ms', multiplier: 1000 },
    { key: 'JSHeapUsedSize', label: 'JS Heap Used', format: 'kb', divider: 1024 }
  ];

  let report = '\n';
  report += '╔═══════════════════════════════════════════════════════════════════╗\n';
  report += '║                    PERFORMANCE COMPARISON REPORT                  ║\n';
  report += '╚═══════════════════════════════════════════════════════════════════╝\n\n';
  
  report += `${labelA}: ${metricsA.url}\n`;
  report += `${labelB}: ${metricsB.url}\n\n`;

  report += '───────────────────────────── TIMING (ms) ──────────────────────────\n\n';
  report += `${'Metric'.padEnd(28)} ${labelA.padStart(12)} ${labelB.padStart(12)} ${'Difference'.padStart(14)}\n`;
  report += '─'.repeat(70) + '\n';

  timingKeys.forEach(({ key, label }) => {
    const valA = metricsA.timing[key] || 0;
    const valB = metricsB.timing[key] || 0;
    const diff = valB - valA;
    const diffPercent = valA > 0 ? ((diff / valA) * 100) : 0;
    
    const diffSign = diff > 0 ? '+' : '';
    const diffColor = diff > 0 ? '🔴' : (diff < 0 ? '🟢' : ' ');
    
    report += `${label.padEnd(28)} ${valA.toFixed(2).padStart(12)} ${valB.toFixed(2).padStart(12)} ${diffColor} ${diffSign}${diff.toFixed(2)}ms (${diffSign}${diffPercent.toFixed(1)}%)\n`;
  });

  report += '\n────────────────────────── CDP METRICS ──────────────────────────\n\n';
  report += `${'Metric'.padEnd(28)} ${labelA.padStart(12)} ${labelB.padStart(12)} ${'Difference'.padStart(14)}\n`;
  report += '─'.repeat(70) + '\n';

  cdpKeys.forEach(({ key, label, format, multiplier = 1, divider = 1 }) => {
    const rawA = metricsA.cdpMetrics[key] || 0;
    const rawB = metricsB.cdpMetrics[key] || 0;
    const valA = (rawA * multiplier) / divider;
    const valB = (rawB * multiplier) / divider;
    const diff = valB - valA;
    
    const diffSign = diff > 0 ? '+' : '';
    const diffColor = diff > 0 ? '🔴' : (diff < 0 ? '🟢' : ' ');
    
    const displayA = format === 'int' ? valA.toFixed(0) : valA.toFixed(2);
    const displayB = format === 'int' ? valB.toFixed(0) : valB.toFixed(2);
    const displayDiff = format === 'int' ? `${diffSign}${diff.toFixed(0)}` : `${diffSign}${diff.toFixed(2)}`;
    
    report += `${label.padEnd(28)} ${displayA.padStart(12)} ${displayB.padStart(12)} ${diffColor} ${displayDiff}\n`;
  });

  report += '\n──────────────────────────────── SUMMARY ─────────────────────────────\n\n';
  
  const timingImprovements = timingKeys.filter(({ key }) => (metricsB.timing[key] || 0) < (metricsA.timing[key] || 0)).length;
  const timingRegressions = timingKeys.filter(({ key }) => (metricsB.timing[key] || 0) > (metricsA.timing[key] || 0)).length;
  
  report += `🟢 Improved metrics: ${timingImprovements}\n`;
  report += `🔴 Regressed metrics: ${timingRegressions}\n`;
  report += `⚪ No change: ${timingKeys.length - timingImprovements - timingRegressions}\n\n`;

  if (timingRegressions === 0 && timingImprovements > 0) {
    report += '✅ Overall: Version B shows improvement!\n';
  } else if (timingImprovements === 0 && timingRegressions > 0) {
    report += '⚠️  Overall: Version B shows regression.\n';
  } else {
    report += '📊 Overall: Mixed results, review individual metrics.\n';
  }

  report += '\n' + '═'.repeat(70) + '\n';

  return report;
}

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    urls: [],
    cookieFile: null,
    compare: false
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--compare' || arg === '-c') {
      options.compare = true;
    } else if (arg.startsWith('--cookie=')) {
      options.cookieFile = arg.split('=')[1];
    } else if (arg.startsWith('--')) {
    } else {
      options.urls.push(arg);
    }
  }

  if (options.urls.length >= 2) {
    options.compare = true;
  }

  return options;
}

async function main() {
  const options = parseArgs();

  if (options.cookieFile) {
    config.cookieFile = options.cookieFile;
  }

  if (options.compare && options.urls.length >= 2) {
    console.log(`Running comparison mode...\n`);
    
    console.log(`Testing ${options.urls[0]}...`);
    const metricsA = await collectPerformanceMetrics(options.urls[0]);
    
    console.log(`Testing ${options.urls[1]}...\n`);
    const metricsB = await collectPerformanceMetrics(options.urls[1]);
    
    const report = generateComparisonReport(metricsA, metricsB, 'Version 1', 'Version 2');
    console.log(report);
    
    console.log('\nDetailed JSON results:\n');
    console.log(JSON.stringify({ version1: metricsA, version2: metricsB }, null, 2));
  } else {
    const targetUrl = options.urls[0] || config.url;
    const metrics = await collectPerformanceMetrics(targetUrl);
    console.log(JSON.stringify(metrics, null, 2));
  }
}

main().catch(error => {
  console.error('Error:', error);
  process.exit(1);
});

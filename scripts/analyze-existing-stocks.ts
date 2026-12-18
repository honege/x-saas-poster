import { PrismaClient } from '@prisma/client';
import fs from 'fs';
import path from 'path';

function getDirectUrl(): string {
  const envPath = path.resolve('.env.supabase.backup');
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, 'utf-8');
    const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
    if (match) return match[1];
  }
  const vcheckPath = path.resolve('.env.vcheck');
  if (fs.existsSync(vcheckPath)) {
    const content = fs.readFileSync(vcheckPath, 'utf-8');
    const match = content.match(/DIRECT_URL="?([^"\n\r]+)"?/) || content.match(/DATABASE_URL="?([^"\n\r]+)"?/);
    if (match) return match[1];
  }
  return process.env.DIRECT_URL || process.env.DATABASE_URL || '';
}

async function analyzeStocks() {
  const url = getDirectUrl();
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  const accountId = '8bdb8ad0-8eed-44ba-b8c9-042615e5608c';

  try {
    const allStocks = await prisma.normalPostStock.findMany({
      where: { xAccountId: accountId },
      orderBy: { createdAt: 'asc' },
    });

    console.log(`=== ANALYSIS OF EXISTING ${allStocks.length} STOCKS FOR @iroiro0029 ===`);

    const headerCandidates: any[] = [];
    const quotedStocks: any[] = [];
    const unquotedStocks: any[] = [];
    const stocksWithMedia: any[] = [];
    const stocksWithReply: any[] = [];
    const emptyOrWhitespace: any[] = [];

    const KNOWN_HEADERS = ['投稿', '本文', '投稿本文', 'content', 'text', 'メイン投稿文'];

    allStocks.forEach((s, idx) => {
      const content = s.content;
      const trimmed = content.trim();

      // Check header
      if (KNOWN_HEADERS.includes(trimmed.toLowerCase())) {
        headerCandidates.push({ idx, id: s.id, content, createdAt: s.createdAt });
      }

      // Check quotes
      if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
        quotedStocks.push({ idx, id: s.id, content, createdAt: s.createdAt });
      } else {
        unquotedStocks.push({ idx, id: s.id, content, createdAt: s.createdAt });
      }

      if (s.mediaUrls) stocksWithMedia.push({ idx, id: s.id, media: s.mediaUrls });
      if (s.replyContent) stocksWithReply.push({ idx, id: s.id, reply: s.replyContent });
      if (!trimmed) emptyOrWhitespace.push({ idx, id: s.id });
    });

    console.log('\n--- Summary ---');
    console.log('Total count:', allStocks.length);
    console.log('Header candidate count:', headerCandidates.length, headerCandidates);
    console.log('Enclosed in double quotes count:', quotedStocks.length);
    console.log('NOT enclosed in double quotes count:', unquotedStocks.length);
    console.log('With media count:', stocksWithMedia.length);
    console.log('With reply content count:', stocksWithReply.length);
    console.log('Empty or whitespace count:', emptyOrWhitespace.length);

    console.log('\n--- First 5 stocks (createdAt ASC, chronological order) ---');
    allStocks.slice(0, 5).forEach((s, idx) => {
      console.log(`[${idx}] ID: ${s.id}`);
      console.log(`     Content: ${JSON.stringify(s.content)}`);
      console.log(`     Created: ${s.createdAt.toISOString()}`);
    });

    console.log('\n--- Last 5 stocks (createdAt ASC / Top 5 in UI DESC) ---');
    allStocks.slice(-5).forEach((s, idx) => {
      const realIdx = allStocks.length - 5 + idx;
      console.log(`[${realIdx}] ID: ${s.id}`);
      console.log(`     Content: ${JSON.stringify(s.content)}`);
      console.log(`     Created: ${s.createdAt.toISOString()}`);
    });

    if (unquotedStocks.length > 0) {
      console.log('\n--- Non-quoted stocks sample ---');
      unquotedStocks.forEach(s => console.log(`[${s.idx}] ID: ${s.id}, Content: ${JSON.stringify(s.content)}`));
    }

  } finally {
    await prisma.$disconnect();
  }
}

analyzeStocks().catch(console.error);

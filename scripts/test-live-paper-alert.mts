// Run with node --env-file=.env --import tsx scripts/test-live-paper-alert.ts [--send]
import { homedir } from 'node:os';
import { join } from 'node:path';
process.env.LOG_LEVEL = 'silent';
const { AngelOneSmartApiAdapter } = await import('@tradepulse/broker-adapters');
const { checkExchangeSession } = await import('@tradepulse/market-data');
const { loadEnvConfig } = await import('@tradepulse/shared');
const { NotificationDispatcher } = await import('@tradepulse/notifications');
const { PrismaPlatformRepository } = await import('../apps/api/src/repositories/prisma-repo.js');
const { runMarketScan } = await import('../apps/api/src/scanner-service.js');
const { claimPreview, previewReason, sendPaperPreview } = await import('./live-paper-alert.mjs');
const args = process.argv.slice(2);
if (args.some(a => a !== '--send') || args.length > 1) { console.error('Usage: test-live-paper-alert.ts [--send]'); process.exit(1); }
const send = args.includes('--send');
const env = loadEnvConfig();
const adapter = new AngelOneSmartApiAdapter();
const repo = new PrismaPlatformRepository(env.DATABASE_URL);
try {
  const inst = (await repo.listInstruments()).find(i => i.exchangeCode === 'NSE' && i.tradingSymbol === 'RELIANCE-EQ' && i.instrumentToken === '2885');
  if (!inst) throw Error('INSTRUMENT_NOT_CONFIGURED');
  const holidays = await repo.getExchangeHolidays('NSE');
  const admin = await repo.findUserByEmail(env.ADMIN_EMAIL);
  if (!admin || admin.role !== 'ADMIN') throw Error('ADMIN_NOT_CONFIGURED');
  const settings = await repo.prisma.notificationSetting.findUnique({where:{userId:admin.id}});
  if (send && (!settings?.telegramEnabled || !settings.telegramChatId || settings.telegramChatId !== env.TELEGRAM_CHAT_ID || !env.TELEGRAM_BOT_TOKEN)) {
    console.log('WAIT: enable Telegram in admin settings and match TELEGRAM_CHAT_ID in .env');
  } else if (!checkExchangeSession(Date.now(),'NSE',holidays).isOpen) {
    console.log('WAIT: MARKET_CLOSED');
  } else {
    await adapter.authenticate({apiKey:process.env.ANGEL_ONE_API_KEY!,clientCode:process.env.ANGEL_ONE_CLIENT_CODE!,mpin:process.env.ANGEL_ONE_MPIN!,totpSecret:process.env.ANGEL_ONE_TOTP_SECRET!});
    // Reuse production read-only scanner; no queue or persistence path is enabled.
    const ctx: import('../apps/api/src/scanner-service.js').MarketRuntimeContext = {
      mode:'LIVE', liveAdapter:adapter, livePipeline:null, repo, notifier:new NotificationDispatcher(), queues:null, scannerResults:[],
    };
    const [row] = await runMarketScan(ctx, admin.id, {timeframe:'M5',symbols:['RELIANCE-EQ']});
    console.log('Scanner:', row?.signalType ?? 'WAIT', 'Fresh:', row?.isDataFresh ?? false);
    console.log('Scanner diagnostic:', JSON.stringify({
      signalType: row?.signalType,
      isDataFresh: row?.isDataFresh,
      explanation: row?.explanation,
      brokerConnected: adapter.getHealth().connected,
      availableFields: Object.keys(row ?? {})
    }, null, 2));
    const reason = previewReason(row, Date.now(), settings?.minScore ?? 100);
    if (reason) console.log('WAIT:', reason, 'No Telegram message sent.');
    else if (!send) console.log('PAPER PREVIEW ELIGIBLE (dry run; no Telegram message sent)');
    else {
      const result = await sendPaperPreview({row,minScore:settings!.minScore,recipient:env.TELEGRAM_CHAT_ID!,token:env.TELEGRAM_BOT_TOKEN!,
        claim:(r:typeof row, recipient:string)=>claimPreview(join(homedir(),'.local','state','tradepulse-paper-alerts'),r,recipient),
        healthy:()=>adapter.getHealth().connected && checkExchangeSession(Date.now(),'NSE',holidays).isOpen});
      console.log('TELEGRAM PAPER PREVIEW:',result);
      if (result === 'DELIVERY_UNCONFIRMED') process.exitCode=1;
    }
  }
} catch (e) { console.error('Paper preview diagnostic failed:',e instanceof Error ? e.name : 'UnknownError'); process.exitCode=1; }
finally { await adapter.disconnect(); await repo.prisma.$disconnect(); }

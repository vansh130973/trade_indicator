export interface PlatformIntegrationStatus {
  provider: string;
  phase: 1 | 2 | 3;
  status: 'IMPLEMENTED_READ_ONLY' | 'PLANNED_UNVERIFIED';
  officialDocsUrl: string;
  notes: string;
}

export const PLATFORM_INTEGRATION_REGISTRY: PlatformIntegrationStatus[] = [
  {
    provider: 'TRADINGVIEW_PINE_V6',
    phase: 1,
    status: 'IMPLEMENTED_READ_ONLY',
    officialDocsUrl: 'https://www.tradingview.com/pine-script-docs/',
    notes: 'Pine Script v6 indicator & strategy implemented; webhook ingestion supported.',
  },
  {
    provider: 'ANGEL_ONE',
    phase: 1,
    status: 'IMPLEMENTED_READ_ONLY',
    officialDocsUrl: 'https://smartapi.angelbroking.com/docs',
    notes: 'SmartAPI v1 REST + WebSocket v2 + Option Greeks implemented; requires authorized credentials to live-verify.',
  },
  {
    provider: 'ZERODHA_KITE',
    phase: 2,
    status: 'PLANNED_UNVERIFIED',
    officialDocsUrl: 'https://kite.trade/docs/connect/v3/',
    notes: 'Requires Kite Connect paid API subscription and OAuth daily request_token verification.',
  },
  {
    provider: 'UPSTOX',
    phase: 2,
    status: 'PLANNED_UNVERIFIED',
    officialDocsUrl: 'https://upstox.com/developer/api-documentation/',
    notes: 'Upstox v2 OAuth + Protobuf market feed adapter scheduled for Phase 2 after live doc verification.',
  },
  {
    provider: 'DHAN',
    phase: 2,
    status: 'PLANNED_UNVERIFIED',
    officialDocsUrl: 'https://dhanhq.co/docs/v2/',
    notes: 'DhanHQ v2 Data APIs scheduled for Phase 2 verification.',
  },
  {
    provider: 'GROWW',
    phase: 2,
    status: 'PLANNED_UNVERIFIED',
    officialDocsUrl: 'https://groww.in/trade-api/docs',
    notes: 'Groww Trading API availability and read-only scope require verification before adapter implementation.',
  },
  {
    provider: 'METATRADER_4_5',
    phase: 3,
    status: 'PLANNED_UNVERIFIED',
    officialDocsUrl: 'https://www.mql5.com/en/docs',
    notes: 'MQL4/MQL5 custom indicators and external webhook bridge planned for Phase 3.',
  },
  {
    provider: 'BINANCE',
    phase: 3,
    status: 'PLANNED_UNVERIFIED',
    officialDocsUrl: 'https://developers.binance.com/docs/binance-spot-api-docs',
    notes: 'Public market data & WebSocket streams scheduled for Phase 3.',
  },
];

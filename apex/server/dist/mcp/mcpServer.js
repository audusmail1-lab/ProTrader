import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { ApexCoordinator } from '../engine/apexCoordinator.js';
import { runScenarioBacktest } from '../engine/executionEngine.js';
const SYMBOL_ENUM = z.enum([
    'XAU/USD',
    'XAG/USD',
    'EUR/USD',
    'GBP/USD',
    'USD/JPY',
    'BTC/USD',
    'ETH/USD',
    'US100',
    'US500',
    '1HZ50V',
    'R_100',
    'R_75',
    'R_50',
    '1HZ100V',
    '1HZ75V',
    'BOOM1000',
    'JD25',
]);
async function main() {
    const coordinator = new ApexCoordinator();
    await coordinator.init();
    const server = new McpServer({
        name: 'protrader-apex',
        version: '1.0.0',
    });
    server.tool('scan_markets', 'Scan all PROTrader APEX markets and rank live A+/A/B setups across ARIA, Sentinel, and Oracle.', {}, async () => ({
        content: [
            {
                type: 'text',
                text: JSON.stringify(coordinator.scanAllMarkets(), null, 2),
            },
        ],
    }));
    server.tool('analyze_symbol_full', 'Run deterministic SMC structure, Order Blocks, FVGs, ARIA 10-point checklist, Sentinel regime, and Oracle dual-scenario analysis on a symbol.', { symbol: SYMBOL_ENUM.default('XAU/USD') }, async ({ symbol }) => {
        const analysis = coordinator.analyzeSymbol(symbol);
        return {
            content: [
                {
                    type: 'text',
                    text: JSON.stringify({
                        symbol,
                        price: analysis.technical.price,
                        htfBias: analysis.technical.htfBias,
                        ltfBias: analysis.technical.ltfBias,
                        ema20: analysis.technical.ema20,
                        ema50: analysis.technical.ema50,
                        atr14: analysis.technical.atr14,
                        session: analysis.technical.session,
                        aria: analysis.aria,
                        sentinel: analysis.sentinel,
                        oracle: analysis.oracle,
                    }, null, 2),
                },
            ],
        };
    });
    server.tool('convene_trading_desk', 'Convene the 4-agent PROTrader APEX Trading Desk (ARIA-PRIME, ORACLE-ADVERSARY, SENTINEL-WATCH, APEX-GOVERNOR) and evaluate through the hard-coded Risk Firewall.', {
        symbol: SYMBOL_ENUM.default('XAU/USD'),
        allowAutoExecute: z.boolean().default(false),
    }, async ({ symbol, allowAutoExecute }) => {
        coordinator.selectSymbol(symbol);
        const decision = await coordinator.evaluateDeskOnCurrentState(allowAutoExecute, true);
        return {
            content: [{ type: 'text', text: JSON.stringify(decision, null, 2) }],
        };
    });
    server.tool('get_journal_edge_stats', 'Retrieve empirical win rate, expectancy, profit factor, and adaptive session/ARIA edge matrices from the Quantitative Journal Learner.', {}, async () => ({
        content: [
            {
                type: 'text',
                text: JSON.stringify(coordinator.getSnapshot().analytics, null, 2),
            },
        ],
    }));
    server.tool('run_scenario_backtest', 'Execute a full deterministic backtest of the PROTrader APEX multi-agent + Risk Firewall pipeline over a market regime scenario.', {
        scenarioId: z
            .enum([
            'xau-bos-ob-continuation',
            'xau-london-sweep',
            'eur-ny-reversal',
            'xau-chop-stress',
        ])
            .default('xau-bos-ob-continuation'),
    }, async ({ scenarioId }) => {
        const report = await runScenarioBacktest(scenarioId);
        return {
            content: [{ type: 'text', text: JSON.stringify(report, null, 2) }],
        };
    });
    const transport = new StdioServerTransport();
    await server.connect(transport);
}
main().catch((err) => {
    console.error('PROTrader APEX MCP error:', err);
    process.exit(1);
});
//# sourceMappingURL=mcpServer.js.map
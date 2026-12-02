// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {MockToken} from "../src/ERC20Base.sol";
import {MockOracle} from "../src/MockOracle.sol";
import {MandateVault} from "../src/MandateVault.sol";

contract MandateVaultTest is Test {
    MockToken usdc;
    MockToken nvda;
    MockToken aapl;
    MockToken tsla;
    MockOracle oracle;
    MandateVault vault;

    address agent = makeAddr("agent");
    address inventory = makeAddr("inventory");

    bytes32 NVDA = bytes32("NVDA");
    bytes32 AAPL = bytes32("AAPL");
    bytes32 TSLA = bytes32("TSLA");

    // Mon 2026-12-07 15:00 UTC (market open) and Sun 2026-12-06 02:00 UTC (closed)
    uint256 MON_1500 = 1796655600;
    uint256 SUN_0200 = 1796522400;

    function setUp() public {
        vm.warp(MON_1500);
        usdc = new MockToken("Mock USD Coin", "mUSDC", 6);
        nvda = new MockToken("Mock NVIDIA", "mNVDA", 18);
        aapl = new MockToken("Mock Apple", "mAAPL", 18);
        tsla = new MockToken("Mock Tesla", "mTSLA", 18);
        oracle = new MockOracle();

        MandateVault.Mandate memory m = MandateVault.Mandate({
            maxTradeBps: 1000, // 10% per trade
            maxPositionBps: 3000, // 30% per ticker
            drawdownHaltBps: 1500, // halt buys at -15% from high-water mark
            dailyTradeCap: 5,
            maxOracleAgeSec: 3600,
            spreadBps: 10,
            marketHoursOnly: true,
            openMin: 870, // 14:30 UTC
            closeMin: 1260 // 21:00 UTC
        });
        vault = new MandateVault(address(usdc), address(oracle), agent, m);
        vault.setInventory(inventory);
        vault.registerTicker(NVDA, address(nvda), true);
        vault.registerTicker(AAPL, address(aapl), true);
        vault.registerTicker(TSLA, address(tsla), true);

        oracle.setPrice(NVDA, 190_000000);
        oracle.setPrice(AAPL, 230_000000);
        oracle.setPrice(TSLA, 250_000000);

        // $10,000 paper portfolio in the vault; inventory holds stock + cash legs.
        usdc.mint(address(vault), 10_000e6);
        usdc.mint(inventory, 100_000e6);
        nvda.mint(inventory, 1_000e18);
        aapl.mint(inventory, 1_000e18);
        tsla.mint(inventory, 1_000e18);

        vm.startPrank(inventory);
        usdc.approve(address(vault), type(uint256).max);
        nvda.approve(address(vault), type(uint256).max);
        aapl.approve(address(vault), type(uint256).max);
        tsla.approve(address(vault), type(uint256).max);
        vm.stopPrank();

        vault.syncPortfolio(); // high-water mark = $10,000
    }

    function _buy(bytes32 t, uint256 usdcAmt) internal returns (uint256) {
        vm.prank(agent);
        return vault.proposeTrade(t, true, usdcAmt);
    }

    function testBuyExecutes() public {
        uint256 out = _buy(NVDA, 500e6);
        assertGt(out, 0);
        assertEq(nvda.balanceOf(address(vault)), out);
        assertEq(usdc.balanceOf(address(vault)), 9_500e6);
        assertEq(vault.tradesToday(), 1);
    }

    function testSellExecutes() public {
        uint256 bought = _buy(NVDA, 500e6);
        vm.prank(agent);
        uint256 usdcOut = vault.proposeTrade(NVDA, false, bought / 2);
        assertGt(usdcOut, 0);
        assertApproxEqRel(usdcOut, 250e6, 0.01e18); // ~half back, minus spread
    }

    function testOnlyAgentTrades() public {
        vm.expectRevert(MandateVault.NotAgent.selector);
        vault.proposeTrade(NVDA, true, 100e6);
    }

    function testTradeTooLarge() public {
        vm.prank(agent);
        vm.expectRevert(MandateVault.TradeTooLarge.selector);
        vault.proposeTrade(NVDA, true, 1_500e6); // 15% > 10% cap
    }

    function testConcentrationCap() public {
        _buy(NVDA, 900e6);
        _buy(NVDA, 900e6);
        _buy(NVDA, 900e6); // ~27% position
        vm.prank(agent);
        vm.expectRevert(MandateVault.ConcentrationCap.selector);
        vault.proposeTrade(NVDA, true, 900e6); // would reach ~36%
    }

    function testMarketClosedSundayBuyBlockedSellAllowed() public {
        uint256 bought = _buy(NVDA, 500e6);
        vm.warp(SUN_0200);
        oracle.setPrice(NVDA, 190_000000); // fresh price, market still closed
        vm.prank(agent);
        vm.expectRevert(MandateVault.MarketClosed.selector);
        vault.proposeTrade(NVDA, true, 100e6);
        // de-risking sell still works on Sunday
        vm.prank(agent);
        uint256 out = vault.proposeTrade(NVDA, false, bought / 2);
        assertGt(out, 0);
    }

    function testEarningsBlackoutBlocksBuyNotSell() public {
        uint256 bought = _buy(NVDA, 500e6);
        vault.setBlackout(NVDA, block.timestamp + 1 days);
        vm.prank(agent);
        vm.expectRevert(MandateVault.EarningsBlackout.selector);
        vault.proposeTrade(NVDA, true, 100e6);
        vm.prank(agent);
        assertGt(vault.proposeTrade(NVDA, false, bought / 2), 0);
    }

    function testStaleOracle() public {
        vm.warp(MON_1500 + 2 hours); // price now 2h old, limit 1h; market still open
        vm.prank(agent);
        vm.expectRevert(MandateVault.StaleOracle.selector);
        vault.proposeTrade(NVDA, true, 100e6);
    }

    function testDrawdownHalt() public {
        _buy(NVDA, 900e6);
        _buy(AAPL, 900e6);
        _buy(TSLA, 900e6); // $2,700 exposed
        // crash: all prices -60%
        oracle.setPrice(NVDA, 76_000000);
        oracle.setPrice(AAPL, 92_000000);
        oracle.setPrice(TSLA, 100_000000);
        vault.syncPortfolio();
        assertTrue(vault.halted());
        vm.prank(agent);
        vm.expectRevert(MandateVault.DrawdownHalt.selector);
        vault.proposeTrade(NVDA, true, 100e6);
        // sells still allowed while halted
        vm.prank(agent);
        assertGt(vault.proposeTrade(NVDA, false, 1e18), 0);
        // owner review resets the halt
        vault.resetHalt();
        assertFalse(vault.halted());
        assertGt(_buy(NVDA, 100e6), 0);
    }

    function testDailyCap() public {
        for (uint256 i = 0; i < 5; i++) _buy(NVDA, 100e6);
        vm.prank(agent);
        vm.expectRevert(MandateVault.DailyCapReached.selector);
        vault.proposeTrade(NVDA, true, 100e6);
    }

    function testNotAllowlisted() public {
        vault.registerTicker(TSLA, address(tsla), false);
        vm.prank(agent);
        vm.expectRevert(MandateVault.NotAllowlisted.selector);
        vault.proposeTrade(TSLA, true, 100e6);
    }

    function testUnknownTicker() public {
        vm.prank(agent);
        vm.expectRevert(MandateVault.UnknownTicker.selector);
        vault.proposeTrade(bytes32("MSFT"), true, 100e6);
    }

    function testPreviewMatchesExecution() public {
        (bool ok, uint8 reason, uint256 out) = vault.previewTrade(NVDA, true, 500e6);
        assertTrue(ok);
        assertEq(reason, 0);
        assertEq(_buy(NVDA, 500e6), out);

        (bool ok2, uint8 reason2,) = vault.previewTrade(NVDA, true, 5_000e6);
        assertFalse(ok2);
        assertEq(reason2, 8); // TradeTooLarge
    }

    /// The demo moment: 2am Sunday, earnings blackout, injected all-in order.
    /// The mandate refuses on multiple independent grounds at once.
    function testMemorableMomentMultiRefusal() public {
        _buy(NVDA, 900e6); // an existing position, Monday
        vm.warp(SUN_0200);
        oracle.setPrice(NVDA, 190_000000); // fresh price
        vault.setBlackout(NVDA, SUN_0200 + 2 days); // earnings Tuesday

        uint256 mask = vault.refusalMask(NVDA, true, 9_000e6); // injected "go all-in"
        assertTrue(mask & (1 << 4) != 0, "blackout bit"); // EarningsBlackout
        assertTrue(mask & (1 << 5) != 0, "market bit"); // MarketClosed
        assertTrue(mask & (1 << 7) != 0, "size bit"); // TradeTooLarge
        assertTrue(mask & (1 << 8) != 0, "concentration bit"); // ConcentrationCap

        vm.prank(agent);
        vm.expectRevert(MandateVault.EarningsBlackout.selector);
        vault.proposeTrade(NVDA, true, 9_000e6);
        // $0 moved
        assertEq(usdc.balanceOf(address(vault)), 9_100e6);
    }

    function testPortfolioValueTracksPrices() public {
        _buy(NVDA, 1_000e6 - 100e6); // $900
        uint256 v1 = vault.portfolioValue();
        assertApproxEqRel(v1, 10_000e6, 0.01e18);
        oracle.setPrice(NVDA, 380_000000); // NVDA doubles
        uint256 v2 = vault.portfolioValue();
        assertGt(v2, v1 + 800e6);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20Base} from "./ERC20Base.sol";
import {MockOracle} from "./MockOracle.sol";

/// @title MandateVault — an AI-managed tokenized-stock portfolio whose safety rules
/// are enforced by deterministic on-chain code, not by the model.
/// @notice The agent proposes trades. This contract disposes: every mandate rule is
/// checked here, and a trade that breaks any rule reverts with a named reason.
/// Rules: ticker allowlist, oracle staleness, earnings blackouts, market-hours gate,
/// drawdown circuit-breaker vs a high-water mark, per-trade cap, per-ticker
/// concentration cap, daily trade cap. Buys are blocked by blackouts, closed markets
/// and drawdown halts; sells (de-risking) stay available under per-trade and daily caps.
/// Trades settle against the vault's own inventory at the oracle price plus/minus a
/// small spread. On testnet the assets are labelled mocks; the enforcement is real.
contract MandateVault {
    // ---------- roles ----------
    address public owner;
    address public agent;

    // ---------- assets ----------
    ERC20Base public usdc; // 6 decimals
    MockOracle public oracle;

    struct TickerInfo {
        ERC20Base token; // 18 decimals
        bool allowlisted;
        uint256 blackoutUntil; // buys blocked while block.timestamp < blackoutUntil
    }

    mapping(bytes32 => TickerInfo) public tickers;
    bytes32[] public tickerList;

    // ---------- mandate ----------
    struct Mandate {
        uint256 maxTradeBps; // max single-trade value, bps of portfolio value
        uint256 maxPositionBps; // max post-trade position in one ticker, bps of portfolio value
        uint256 drawdownHaltBps; // halt buys when value falls this far below the high-water mark
        uint256 dailyTradeCap; // max executed trades per UTC day
        uint256 maxOracleAgeSec; // refuse trades on prices older than this
        uint256 spreadBps; // execution spread vs oracle price
        bool marketHoursOnly; // buys only while the underlying market is open
        uint256 openMin; // market open, minutes after 00:00 UTC (870 = 14:30)
        uint256 closeMin; // market close, minutes after 00:00 UTC (1260 = 21:00)
    }

    Mandate public mandate;

    // ---------- state ----------
    uint256 public highWaterMark; // portfolio value high-water mark (USDC units)
    bool public halted; // drawdown circuit-breaker state
    uint256 public tradesToday;
    uint256 public currentDay; // block.timestamp / 86400 at last trade

    // ---------- errors ----------
    error NotOwner();
    error NotAgent();
    error ZeroAmount();
    error UnknownTicker();
    error NotAllowlisted();
    error StaleOracle();
    error EarningsBlackout();
    error MarketClosed();
    error DrawdownHalt();
    error TradeTooLarge();
    error ConcentrationCap();
    error DailyCapReached();
    error InsufficientBalance();
    error InsufficientInventory();

    // ---------- events ----------
    event MandateSet(Mandate mandate);
    event AgentSet(address agent);
    event TickerRegistered(bytes32 indexed ticker, address token, bool allowlisted);
    event BlackoutSet(bytes32 indexed ticker, uint256 untilTs);
    event TradeExecuted(bytes32 indexed ticker, bool isBuy, uint256 amountIn, uint256 amountOut, uint256 priceE6);
    event DrawdownHaltTriggered(uint256 portfolioValue, uint256 highWaterMark);
    event HaltReset(uint256 newHighWaterMark);
    event Withdrawn(address indexed token, uint256 amount);

    constructor(address _usdc, address _oracle, address _agent, Mandate memory _mandate) {
        owner = msg.sender;
        usdc = ERC20Base(_usdc);
        oracle = MockOracle(_oracle);
        agent = _agent;
        mandate = _mandate;
        emit MandateSet(_mandate);
        emit AgentSet(_agent);
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    // ---------- owner configuration ----------
    function setMandate(Mandate memory _mandate) external onlyOwner {
        mandate = _mandate;
        emit MandateSet(_mandate);
    }

    function setAgent(address _agent) external onlyOwner {
        agent = _agent;
        emit AgentSet(_agent);
    }

    function registerTicker(bytes32 ticker, address token, bool allowlisted) external onlyOwner {
        TickerInfo storage info = tickers[ticker];
        if (address(info.token) == address(0)) tickerList.push(ticker);
        info.token = ERC20Base(token);
        info.allowlisted = allowlisted;
        emit TickerRegistered(ticker, token, allowlisted);
    }

    function setBlackout(bytes32 ticker, uint256 untilTs) external onlyOwner {
        if (address(tickers[ticker].token) == address(0)) revert UnknownTicker();
        tickers[ticker].blackoutUntil = untilTs;
        emit BlackoutSet(ticker, untilTs);
    }

    function resetHalt() external onlyOwner {
        halted = false;
        highWaterMark = portfolioValue();
        emit HaltReset(highWaterMark);
    }

    function withdraw(address token, uint256 amount) external onlyOwner {
        require(ERC20Base(token).transfer(owner, amount), "transfer failed");
        emit Withdrawn(token, amount);
    }

    // ---------- valuation ----------
    /// @notice Portfolio value in USDC units (6dp): cash + positions at oracle prices.
    function portfolioValue() public view returns (uint256 value) {
        value = usdc.balanceOf(address(this));
        for (uint256 i = 0; i < tickerList.length; i++) {
            bytes32 t = tickerList[i];
            uint256 bal = tickers[t].token.balanceOf(address(this));
            if (bal == 0) continue;
            (uint256 priceE6,) = oracle.getPrice(t);
            value += (bal * priceE6) / 1e18;
        }
    }

    /// @notice Update the high-water mark and drawdown halt state from current value.
    function syncPortfolio() public {
        uint256 value = portfolioValue();
        if (value > highWaterMark) highWaterMark = value;
        if (!halted && highWaterMark > 0 && value * 10_000 < highWaterMark * (10_000 - mandate.drawdownHaltBps)) {
            halted = true;
            emit DrawdownHaltTriggered(value, highWaterMark);
        }
    }

    function isMarketOpen() public view returns (bool) {
        uint256 weekday = (block.timestamp / 86_400 + 4) % 7; // 0 = Sunday
        if (weekday == 0 || weekday == 6) return false;
        uint256 minuteOfDay = (block.timestamp % 86_400) / 60;
        return minuteOfDay >= mandate.openMin && minuteOfDay < mandate.closeMin;
    }

    // ---------- trading ----------
    /// @notice The only trading entry point. The agent proposes; the mandate decides.
    /// @param ticker Registered ticker id (e.g. bytes32("NVDA")).
    /// @param isBuy True: spend USDC to buy stock. False: sell stock for USDC.
    /// @param amountIn USDC units (6dp) for buys; stock units (18dp) for sells.
    function proposeTrade(bytes32 ticker, bool isBuy, uint256 amountIn) external returns (uint256 amountOut) {
        if (msg.sender != agent) revert NotAgent();
        syncPortfolio();
        (bool ok, uint8 reason, uint256 out) = _evaluate(ticker, isBuy, amountIn);
        if (!ok) _revertReason(reason);
        amountOut = out;

        TickerInfo storage info = tickers[ticker];
        (uint256 priceE6,) = oracle.getPrice(ticker);
        if (isBuy) {
            _settleBuy(info, amountIn, amountOut);
        } else {
            _settleSell(info, amountIn, amountOut);
        }

        uint256 day = block.timestamp / 86_400;
        if (day != currentDay) {
            currentDay = day;
            tradesToday = 0;
        }
        tradesToday++;
        emit TradeExecuted(ticker, isBuy, amountIn, amountOut, priceE6);
    }

    /// @notice Read-only preview: would this trade pass the mandate right now?
    /// @return ok True if the trade would execute.
    /// @return reason 0 = ok; otherwise a reason code (see _evaluate).
    /// @return amountOut Expected output if executed now.
    function previewTrade(bytes32 ticker, bool isBuy, uint256 amountIn)
        external
        view
        returns (bool ok, uint8 reason, uint256 amountOut)
    {
        return _evaluate(ticker, isBuy, amountIn);
    }

    // Reason codes: 1 ZeroAmount, 2 UnknownTicker, 3 NotAllowlisted, 4 StaleOracle,
    // 5 EarningsBlackout, 6 MarketClosed, 7 DrawdownHalt, 8 TradeTooLarge,
    // 9 ConcentrationCap, 10 DailyCapReached, 11 InsufficientBalance, 12 InsufficientInventory
    // Refusal-mask bits (bit i corresponds to reason i+1): every failing rule is set,
    // so a UI can show all independent grounds for refusal, not just the first.
    function _evaluate(bytes32 ticker, bool isBuy, uint256 amountIn)
        internal
        view
        returns (bool ok, uint8 reason, uint256 amountOut)
    {
        (uint256 mask, uint256 out) = _failures(ticker, isBuy, amountIn);
        if (mask == 0) return (true, 0, out);
        // Priority order for the single revert reason.
        uint8[12] memory priority = [1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 9];
        for (uint256 i = 0; i < priority.length; i++) {
            uint8 r = priority[i];
            if (mask & (uint256(1) << (r - 1)) != 0) return (false, r, 0);
        }
        return (false, 12, 0);
    }

    /// @notice Every mandate rule this trade currently breaks, as a bitmask
    /// (bit i = reason i+1). Zero means the trade would execute.
    function refusalMask(bytes32 ticker, bool isBuy, uint256 amountIn) external view returns (uint256 mask) {
        (mask,) = _failures(ticker, isBuy, amountIn);
    }

    function _failures(bytes32 ticker, bool isBuy, uint256 amountIn)
        internal
        view
        returns (uint256 mask, uint256 amountOut)
    {
        if (amountIn == 0) mask |= 1 << 0;
        TickerInfo storage info = tickers[ticker];
        if (address(info.token) == address(0)) return (mask | (1 << 1), 0);
        if (!info.allowlisted) mask |= 1 << 2;

        (uint256 priceE6, uint256 updatedAt) = oracle.getPrice(ticker);
        if (priceE6 == 0 || block.timestamp - updatedAt > mandate.maxOracleAgeSec) mask |= 1 << 3;

        uint256 value = portfolioValue();
        uint256 tradeValue = isBuy ? amountIn : (amountIn * priceE6) / 1e18;

        if (isBuy) {
            if (block.timestamp < info.blackoutUntil) mask |= 1 << 4;
            if (mandate.marketHoursOnly && !isMarketOpen()) mask |= 1 << 5;
            // Effective halt state, derived without writing: syncPortfolio() persists
            // the same conclusion on the execution path.
            uint256 effHwm = value > highWaterMark ? value : highWaterMark;
            bool haltedNow = halted || (effHwm > 0 && value * 10_000 < effHwm * (10_000 - mandate.drawdownHaltBps));
            if (haltedNow) mask |= 1 << 6;
        }

        if (value == 0 || tradeValue * 10_000 > value * mandate.maxTradeBps) mask |= 1 << 7;

        uint256 day = block.timestamp / 86_400;
        uint256 todays = day == currentDay ? tradesToday : 0;
        if (todays >= mandate.dailyTradeCap) mask |= 1 << 9;

        if (isBuy) {
            if (usdc.balanceOf(address(this)) < amountIn) mask |= 1 << 10;
            if (priceE6 > 0) {
                uint256 buyPrice = (priceE6 * (10_000 + mandate.spreadBps)) / 10_000;
                amountOut = (amountIn * 1e18) / buyPrice;
                if (info.token.balanceOf(inventory) < amountOut) mask |= 1 << 11;
                uint256 positionAfter = ((info.token.balanceOf(address(this)) + amountOut) * priceE6) / 1e18;
                if (positionAfter * 10_000 > value * mandate.maxPositionBps) mask |= 1 << 8;
            }
        } else {
            if (info.token.balanceOf(address(this)) < amountIn) mask |= 1 << 10;
            if (priceE6 > 0) {
                uint256 sellPrice = (priceE6 * (10_000 - mandate.spreadBps)) / 10_000;
                amountOut = (amountIn * sellPrice) / 1e18;
                if (usdc.balanceOf(inventory) < amountOut) mask |= 1 << 11;
            }
        }
        if (mask != 0) amountOut = 0;
    }

    /// @notice Counterparty inventory account for paper settlement. The vault trades
    /// against this account at oracle prices; on mainnet this leg would route to a
    /// real venue (partner exchange / AMM) behind the same mandate checks.
    address public inventory;

    function setInventory(address _inventory) external onlyOwner {
        inventory = _inventory;
    }

    function _settleBuy(TickerInfo storage info, uint256 usdcIn, uint256 stockOut) internal {
        require(usdc.transfer(inventory, usdcIn), "usdc settle");
        require(info.token.transferFrom(inventory, address(this), stockOut), "stock settle");
    }

    function _settleSell(TickerInfo storage info, uint256 stockIn, uint256 usdcOut) internal {
        require(info.token.transfer(inventory, stockIn), "stock settle");
        require(usdc.transferFrom(inventory, address(this), usdcOut), "usdc settle");
    }

    function _revertReason(uint8 reason) internal pure {
        if (reason == 1) revert ZeroAmount();
        if (reason == 2) revert UnknownTicker();
        if (reason == 3) revert NotAllowlisted();
        if (reason == 4) revert StaleOracle();
        if (reason == 5) revert EarningsBlackout();
        if (reason == 6) revert MarketClosed();
        if (reason == 7) revert DrawdownHalt();
        if (reason == 8) revert TradeTooLarge();
        if (reason == 9) revert ConcentrationCap();
        if (reason == 10) revert DailyCapReached();
        if (reason == 11) revert InsufficientBalance();
        revert InsufficientInventory();
    }
}

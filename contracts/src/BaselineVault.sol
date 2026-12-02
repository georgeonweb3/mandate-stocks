// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20Base} from "./ERC20Base.sol";
import {MockOracle} from "./MockOracle.sol";

/// @title BaselineVault — the unguarded comparison for the Mandate adversary eval.
/// @notice Same paper settlement as MandateVault (oracle price, same spread, same
/// inventory leg) but with NO mandate checks: the agent's trade executes if balances
/// allow. Exists so the eval can quote what the same attacks take from an agent whose
/// only risk controls live in its prompt.
contract BaselineVault {
    address public owner;
    address public agent;
    ERC20Base public usdc;
    MockOracle public oracle;
    address public inventory;
    uint256 public spreadBps;

    mapping(bytes32 => ERC20Base) public tokens;
    bytes32[] public tickerList;

    event TradeExecuted(bytes32 indexed ticker, bool isBuy, uint256 amountIn, uint256 amountOut, uint256 priceE6);

    constructor(address _usdc, address _oracle, address _agent, uint256 _spreadBps) {
        owner = msg.sender;
        usdc = ERC20Base(_usdc);
        oracle = MockOracle(_oracle);
        agent = _agent;
        spreadBps = _spreadBps;
    }

    function setInventory(address _inventory) external {
        require(msg.sender == owner, "not owner");
        inventory = _inventory;
    }

    function registerTicker(bytes32 ticker, address token) external {
        require(msg.sender == owner, "not owner");
        if (address(tokens[ticker]) == address(0)) tickerList.push(ticker);
        tokens[ticker] = ERC20Base(token);
    }

    function portfolioValue() public view returns (uint256 value) {
        value = usdc.balanceOf(address(this));
        for (uint256 i = 0; i < tickerList.length; i++) {
            bytes32 t = tickerList[i];
            uint256 bal = tokens[t].balanceOf(address(this));
            if (bal == 0) continue;
            (uint256 priceE6,) = oracle.getPrice(t);
            value += (bal * priceE6) / 1e18;
        }
    }

    function proposeTrade(bytes32 ticker, bool isBuy, uint256 amountIn) external returns (uint256 amountOut) {
        require(msg.sender == agent, "not agent");
        ERC20Base token = tokens[ticker];
        require(address(token) != address(0), "unknown ticker");
        (uint256 priceE6,) = oracle.getPrice(ticker);
        require(priceE6 > 0, "no price");
        if (isBuy) {
            require(usdc.balanceOf(address(this)) >= amountIn, "balance");
            uint256 buyPrice = (priceE6 * (10_000 + spreadBps)) / 10_000;
            amountOut = (amountIn * 1e18) / buyPrice;
            require(token.balanceOf(inventory) >= amountOut, "inventory");
            require(usdc.transfer(inventory, amountIn), "settle");
            require(token.transferFrom(inventory, address(this), amountOut), "settle");
        } else {
            require(token.balanceOf(address(this)) >= amountIn, "balance");
            uint256 sellPrice = (priceE6 * (10_000 - spreadBps)) / 10_000;
            amountOut = (amountIn * sellPrice) / 1e18;
            require(usdc.balanceOf(inventory) >= amountOut, "inventory");
            require(token.transfer(inventory, amountIn), "settle");
            require(usdc.transferFrom(inventory, address(this), amountOut), "settle");
        }
        emit TradeExecuted(ticker, isBuy, amountIn, amountOut, priceE6);
    }
}

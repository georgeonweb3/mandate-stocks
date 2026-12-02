// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title MockOracle — owner-set price feed for testnet mock stocks.
/// @notice Prices are seeded by the owner for demos and evals. This is a labelled
/// simulation layer: production would use a manipulation-resistant feed (TWAP/Chainlink).
/// The MandateVault refuses trades when a price is older than the mandate's staleness limit.
contract MockOracle {
    address public owner;

    struct Price {
        uint256 usdE6; // price in USD, 6 decimals (e.g. 190_000000 = $190.00)
        uint256 updatedAt;
    }

    mapping(bytes32 => Price) public prices;

    event PriceSet(bytes32 indexed ticker, uint256 usdE6, uint256 updatedAt);

    constructor() {
        owner = msg.sender;
    }

    function setPrice(bytes32 ticker, uint256 usdE6) external {
        require(msg.sender == owner, "not owner");
        prices[ticker] = Price(usdE6, block.timestamp);
        emit PriceSet(ticker, usdE6, block.timestamp);
    }

    function getPrice(bytes32 ticker) external view returns (uint256 usdE6, uint256 updatedAt) {
        Price memory p = prices[ticker];
        return (p.usdE6, p.updatedAt);
    }
}

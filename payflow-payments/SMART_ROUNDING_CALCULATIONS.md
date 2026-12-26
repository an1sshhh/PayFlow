# Smart Rounding for Plus Points Redemption

## Executive Summary (For Business Teams)

**What does this do?**
When customers redeem Plus Points to pay for purchases, the system intelligently calculates the exact number of points needed for full payment, ensuring fairness and consistency.

**Why is it important?**

- ✅ **Consistency**: Same order amount always shows the same points, whether it's 10 AED or 100 AED
- ✅ **Fairness**: Customers use the **minimum points** necessary (not more than needed)
- ✅ **Accuracy**: Handles decimal points correctly (since 1 point = 0.75 AED, calculations aren't always whole numbers)

**The Challenge:**
When converting points to cash (e.g., 1 Plus Point = 0.75 AED), simple division creates decimals:

- Order: 10 AED
- Exact points needed: 10 ÷ 0.75 = 13.333...
- Should we show **13.33** or **13.34** points?

**Our Solution:**
The system uses "smart rounding" to pick the **lowest number of points** that fully covers the order amount.

---

## Overview (For Technical Teams)

This document explains the step-by-step calculation logic for determining the maximum points required for full redemption in the Emirates NBD Plus Points payment system.

---

## How It Works (Simple Explanation)

Think of it like making change at a store:

- You have coins (points) and need to pay an exact amount
- You want to use the **fewest coins possible**
- But the coins don't always divide evenly into the price

### Example: Paying 10 AED with Points

- 1 Plus Point = 0.75 AED
- To pay 10 AED, you need: 10 ÷ 0.75 = 13.333... points
- Since you can't use 13.333 points, should you use 13.33 or 13.34?

**The system checks:**

1. **13.33 points** converts to → 9.9975 AED → **rounds to 10.00 AED** ✅ (Perfect!)
2. **13.34 points** converts to → 10.005 AED → **rounds to 10.01 AED** ❌ (Too much!)

**Result:** System chooses **13.33 points** because it's the minimum needed.

---

## Real-World Examples

### Example 1: Order 10 AED

**Given:** 1 Point = 0.75 AED

| Points | Converts To | Rounded | Full Payment?           | Used?           |
| ------ | ----------- | ------- | ----------------------- | --------------- |
| 13.32  | 9.99 AED    | 9.99    | ❌ No (short by 0.01)   | No              |
| 13.33  | 9.9975 AED  | 10.00   | ✅ Yes                  | **✅ Selected** |
| 13.34  | 10.005 AED  | 10.01   | ❌ No (exceeds by 0.01) | No              |

**Answer: 13.33 points** (minimum needed for full payment)

---

### Example 2: Order 25 AED

**Given:** 1 Point = 0.75 AED

| Points | Converts To | Rounded | Full Payment?         | Used?           |
| ------ | ----------- | ------- | --------------------- | --------------- |
| 33.32  | 24.99 AED   | 24.99   | ❌ No (short by 0.01) | No              |
| 33.33  | 24.9975 AED | 25.00   | ✅ Yes                | **✅ Selected** |
| 33.34  | 25.005 AED  | 25.01   | ❌ No (exceeds)       | No              |

**Answer: 33.33 points**

---

### Example 3: Order 100 AED

**Given:** 1 Point = 0.75 AED

| Points | Converts To | Rounded | Full Payment?         | Used?           |
| ------ | ----------- | ------- | --------------------- | --------------- |
| 133.32 | 99.99 AED   | 99.99   | ❌ No (short by 0.01) | No              |
| 133.33 | 99.9975 AED | 100.00  | ✅ Yes                | **✅ Selected** |
| 133.34 | 100.005 AED | 100.01  | ❌ No (exceeds)       | No              |

**Answer: 133.33 points**

---

### Example 4: Order 24.76 AED (Edge Case)

**Given:** 1 Point = 0.75 AED

| Points | Converts To | Rounded | Full Payment?         | Used?           |
| ------ | ----------- | ------- | --------------------- | --------------- |
| 33.00  | 24.75 AED   | 24.75   | ❌ No (short by 0.01) | No              |
| 33.01  | 24.7575 AED | 24.76   | ✅ Yes                | **✅ Selected** |
| 33.02  | 24.765 AED  | 24.77   | ❌ No (exceeds)       | No              |

**Answer: 33.01 points**

---

## Key Rules

### Rule 1: Always Round Cash (Not Points)

✅ Correct: Calculate points → Convert to cash → **Round cash amount**  
❌ Wrong: Round points first

**Why?** Because 13.33 points and 13.34 points can both round to 10.00 AED. We pick the lower one.

### Rule 2: Prefer Fewer Points

When multiple point amounts give the same cash value, always choose the **lower points**.

**Example:**

- 13.33 points → 10.00 AED
- 13.34 points → 10.00 AED (due to rounding)
- **Use 13.33** ✅ (fewer points used)

### Rule 3: Tolerance Threshold

Allow tiny overages (up to 0.05 AED) to enable full redemption.

**Why?** Sometimes exact math isn't possible. We allow a 5-cent tolerance to avoid forcing customers to pay cash for tiny amounts.

**Example:**

- Order: 24.76 AED, Points: 33.01
- Exact conversion: 24.7575 AED
- Overage: 0.0025 AED (less than 0.05)
- **Allowed** ✅ because overage is negligible

---

## Configuration Settings

### `allowSmartRounding` (Default: `true`)

- **ON**: System uses smart logic to find best point amount
- **OFF**: System uses strict rounding down (might prevent full redemption in some cases)

**Recommendation:** Keep **ON** for best customer experience

### `smartRoundingThreshold` (Default: `0.05` AED)

- Maximum overage allowed (in AED)
- Only applies when enabling full redemption

**Example:**

- Threshold: 0.05 AED (5 cents)
- If points convert to 24.79 for a 24.76 order (overage = 0.03), it's **allowed** ✅
- If points convert to 24.82 for a 24.76 order (overage = 0.06), it's **rejected** ❌

### `useRoundUpLogic` (Default: `false`) **[TEMPORARY FEATURE]**

- **OFF** (default): Use smart rounding logic (optimal, finds minimum points needed)
- **ON**: Always round points **up** to next cent (simpler but uses more points)

**What does Round-Up do?**

When ON, the system always rounds the exact points needed **up** to the next hundredth:

- Order 10 AED → Exact: 13.333... → Rounds to **13.34 points** (instead of 13.33)
- Order 25 AED → Exact: 33.333... → Rounds to **33.34 points** (instead of 33.33)

**Why is this temporary?**

- Round-up is **simpler** but customers use **more points** than necessary
- Smart rounding is **optimal** (uses minimum points) but more complex
- This flag allows switching between modes based on business requirements

**Recommendation:** Keep **OFF** (smart rounding) for best customer value

---

## Technical Implementation (For Developers)

---

## Technical Implementation (For Developers)

### Algorithm Overview

The system uses a 4-step process:

1. **Calculate Test Points** (rounded down)
2. **Try Next Point** (one step up)
3. **Apply Smart Rounding Logic**
4. **Choose Best Value**

### Step 1: Calculate Test Points

Start with the floored value (rounded down to increment step):

```javascript
exactPointsNeeded = orderAmount / conversionRatio;
testPoints = Math.floor(exactPointsNeeded / incrementStep) * incrementStep;
testWorth = Math.round(testPoints * conversionRatio * 100) / 100;
```

**Example:** Order 10 AED, Ratio 0.75, Step 0.01

```
exactPointsNeeded = 10 / 0.75 = 13.333...
testPoints = Math.floor(13.333 / 0.01) * 0.01 = 13.33
testWorth = Math.round(13.33 * 0.75 * 100) / 100 = 10.00
```

### Step 2: Try Next Point

```javascript
nextPoints = testPoints + incrementStep;
nextWorth = Math.round(nextPoints * conversionRatio * 100) / 100;
```

**Example:**

```
nextPoints = 13.33 + 0.01 = 13.34
nextWorth = Math.round(13.34 * 0.75 * 100) / 100 = 10.01
```

### Step 3: Smart Rounding Logic

Uses `epsilon = 0.001` for floating-point precision handling.

#### Case 1: Next Step = Exact Full Redemption

```javascript
if (nextWorth === orderAmount && testWorth < orderAmount - epsilon) {
	useSmartRounding = true;
}
```

**When:** Next step equals order amount AND test step hasn't already achieved it

**Example:** Order 25 AED

```
testPoints = 33.32 → testWorth = 24.99
nextPoints = 33.33 → nextWorth = 25.00 ✓
Use 33.33 (enables full redemption)
```

#### Case 2: Next Step Overshoots Slightly

```javascript
if (nextWorth > orderAmount && testWorth < orderAmount - epsilon) {
	overage = nextWorth - orderAmount;
	currentRemaining = orderAmount - testWorth;

	if (overage <= threshold && currentRemaining <= threshold) {
		useSmartRounding = true;
	}
}
```

**When:** Next step overshoots but both overage AND remaining are within threshold (0.05 AED)

**Example:** Order 24.76 AED

```
testPoints = 33.00 → testWorth = 24.75 (remaining: 0.01)
nextPoints = 33.01 → nextWorth = 24.76 (overage: 0.00)
Both within 0.05 threshold → Use 33.01 ✓
```

### Step 4: Final Decision

```javascript
epsilon = 0.001;

if ((nextWorth <= orderAmount && testWorth < orderAmount - epsilon) || useSmartRounding) {
	pointsToUse = nextPoints;
} else {
	pointsToUse = testPoints;
}
```

**Key Check:** `testWorth < orderAmount - epsilon`

- Prevents using nextPoints when testPoints already achieved full redemption
- Handles JavaScript floating-point precision issues

### Why Epsilon (0.001)?

JavaScript floating-point math can be imprecise:

```
10.00 - 10.00 might equal 0.0000000001 (not exactly 0)
```

Using `epsilon = 0.001` (0.1 cents) as tolerance prevents false comparisons:

```
✅ Check: testWorth < orderAmount - 0.001
❌ Don't: testWorth < orderAmount
```

---

## Detailed Calculation Examples

### Scenario 1: Order 10 AED → Result: 13.33 Points

```
Step 1: testPoints = 13.33 → testWorth = 10.00 ✓ (full redemption)
Step 2: nextPoints = 13.34 → nextWorth = 10.00 (also rounds to 10.00)

Step 3: Check Case 1
  ├─ nextWorth (10.00) === orderAmount (10.00)? YES
  ├─ testWorth (10.00) < orderAmount - epsilon (9.999)? NO
  └─ Case 1 does NOT apply

Step 4: Final Decision
  ├─ nextWorth (10.00) <= orderAmount (10.00)? YES
  ├─ testWorth (10.00) < orderAmount - epsilon (9.999)? NO
  ├─ useSmartRounding? NO
  └─ Use testPoints = 13.33 ✓
```

**Why 13.33?** testPoints already achieved full redemption, no need for more points.

---

### Scenario 2: Order 25 AED → Result: 33.33 Points

```
Step 1: testPoints = 33.32 → testWorth = 24.99 (short by 0.01)
Step 2: nextPoints = 33.33 → nextWorth = 25.00 ✓

Step 3: Check Case 1
  ├─ nextWorth (25.00) === orderAmount (25.00)? YES
  ├─ testWorth (24.99) < orderAmount - epsilon (24.999)? YES
  └─ Case 1 applies! useSmartRounding = true

Step 4: Final Decision
  ├─ useSmartRounding? YES
  └─ Use nextPoints = 33.33 ✓
```

**Why 33.33?** testPoints (33.32) was short, nextPoints (33.33) achieves full redemption.

---

### Scenario 3: Order 100 AED → Result: 133.33 Points

```
Step 1: testPoints = 133.33 → testWorth = 100.00 ✓ (full redemption)
Step 2: nextPoints = 133.34 → nextWorth = 100.01 (exceeds)

Step 3: Check Case 1
  ├─ nextWorth (100.01) === orderAmount (100.00)? NO
  └─ Case 1 does NOT apply

  Check Case 2
  ├─ nextWorth (100.01) > orderAmount (100.00)? YES
  ├─ testWorth (100.00) < orderAmount - epsilon (99.999)? NO
  └─ Case 2 does NOT apply

Step 4: Final Decision
  ├─ nextWorth (100.01) <= orderAmount (100.00)? NO
  ├─ useSmartRounding? NO
  └─ Use testPoints = 133.33 ✓
```

**Why 133.33?** testPoints already achieved full redemption, nextPoints would exceed.

---

### Scenario 4: Order 24.76 AED → Result: 33.01 Points

```
Step 1: testPoints = 33.00 → testWorth = 24.75 (short by 0.01)
Step 2: nextPoints = 33.01 → nextWorth = 24.76 ✓

Step 3: Check Case 1
  ├─ nextWorth (24.76) === orderAmount (24.76)? YES
  ├─ testWorth (24.75) < orderAmount - epsilon (24.759)? YES
  └─ Case 1 applies! useSmartRounding = true

Step 4: Final Decision
  ├─ useSmartRounding? YES
  └─ Use nextPoints = 33.01 ✓
```

**Why 33.01?** nextPoints achieves exact full redemption.

---

## Tab-Specific Implementation

### Tab 1: Points Only (No Slider)

- Fixed 2 decimal precision (step = 0.01)
- No slider UI, automatic calculation only
- Same smart rounding logic as Tab 3

### Tab 3: Card + Points (With Slider)

- Configurable increment step from API
- Aligns points to valid step sequence
- Full smart rounding implementation
- User can adjust via slider

---

## Configuration Reference

---

## Configuration Reference

```javascript
CONFIG = {
	allowSmartRounding: true, // Enable/disable smart rounding
	smartRoundingThreshold: 0.05, // Max overage allowed (in AED)
	useRoundUpLogic: false, // [TEMPORARY] Enable simple round-up instead of smart rounding
};
```

### allowSmartRounding

| Value            | Behavior                   | Use Case                                     |
| ---------------- | -------------------------- | -------------------------------------------- |
| `true` (default) | Apply smart rounding logic | **Recommended** - Better customer experience |
| `false`          | Strict flooring only       | Edge cases where exact rounding is required  |

### useRoundUpLogic **[TEMPORARY FEATURE]**

| Value             | Behavior                           | Example (10 AED) | Use Case                                       |
| ----------------- | ---------------------------------- | ---------------- | ---------------------------------------------- |
| `false` (default) | Smart rounding (minimum points)    | 13.33 points     | **Recommended** - Uses fewest points           |
| `true`            | Always round up (simpler but more) | 13.34 points     | Temporary mode if requested by business/client |

**Important:** When `useRoundUpLogic = true`, the system ignores `allowSmartRounding` and uses simple ceiling logic instead.

### smartRoundingThreshold

| Value            | Description                 | Example                                                |
| ---------------- | --------------------------- | ------------------------------------------------------ |
| `0.05` (default) | Allow up to 5 cents overage | 24.76 order can use 33.01 points (converts to 24.7575) |
| `0.01`           | Very strict (1 cent)        | More conservative approach                             |
| `0.10`           | Relaxed (10 cents)          | More flexible for customers                            |

**Note:** Only applies to Case 2 (overshoot scenarios). Does not affect Case 1 (exact match).

---

## Quick Reference

### For Business Teams

| Question                              | Answer                                                     |
| ------------------------------------- | ---------------------------------------------------------- |
| How does it pick the points?          | Uses the **minimum points** that fully cover the order     |
| Is it consistent?                     | Yes! Same order = same points, always                      |
| Can customers trust it?               | Yes! System always favors the customer (fewer points used) |
| What if exact payment isn't possible? | Allows up to 5 cents tolerance to enable full redemption   |

### For Development Teams

| Component       | Value        | Purpose                             |
| --------------- | ------------ | ----------------------------------- |
| Rounding Method | `Math.round` | Consistent with display logic       |
| Epsilon         | `0.001`      | Floating-point precision handling   |
| Threshold       | `0.05`       | Maximum overage for full redemption |
| Step Alignment  | Yes (Tab 3)  | Ensures slider values are valid     |

---

## Testing Guide

### Test Cases to Verify

| Order Amount | Ratio | Expected Points | Why                                         |
| ------------ | ----- | --------------- | ------------------------------------------- |
| 10 AED       | 0.75  | 13.33           | testPoints already achieves full redemption |
| 25 AED       | 0.75  | 33.33           | nextPoints enables full redemption          |
| 100 AED      | 0.75  | 133.33          | testPoints already achieves full redemption |
| 24.76 AED    | 0.75  | 33.01           | nextPoints achieves exact match             |
| 1 AED        | 0.75  | 1.33            | Confirms logic works for small amounts      |
| 1000 AED     | 0.75  | 1333.33         | Confirms logic works for large amounts      |

### Edge Cases

1. **Very Small Orders** (< 1 AED)
   - Ensures minimum points logic works

2. **Very Large Orders** (> 1000 AED)
   - Tests performance and accuracy with large numbers

3. **Different Ratios** (0.5, 0.83, 1.0, 1.5)
   - Confirms algorithm works with various conversion rates

4. **Different Steps** (0.01, 0.1, 1.0)
   - Tests increment step alignment

---

## Summary

### The Goal

Determine the **minimum number of points** needed to fully pay an order, while handling:

- Decimal conversions (1 point = 0.75 AED)
- Rounding precision (JavaScript floating-point math)
- Consistent behavior across all order amounts

### The Solution

1. Start with rounded-down points (testPoints)
2. Try one step higher (nextPoints)
3. Pick the better option using smart logic:
   - If testPoints already works → **use testPoints** (minimum points)
   - If nextPoints enables full redemption → **use nextPoints** (enable full payment)
   - Always prefer fewer points when both give same result

### The Result

- ✅ Consistent: Same input = same output
- ✅ Fair: Customers use minimum points possible
- ✅ Accurate: Handles all edge cases correctly
- ✅ Flexible: Configurable threshold for business needs

---

_Document Version: 1.0_  
_Last Updated: February 20, 2026_

const CHECKOUT = "actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683";

const CHECKS = `name: checks
on: pull_request
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: ${CHECKOUT}
        with:
          persist-credentials: false
      - run: node --test
`;

const REVIEW = `name: review
on:
  pull_request:
    types: [opened]
permissions:
  contents: read
  pull-requests: write
jobs:
  comment:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - env:
          GH_TOKEN: \${{ github.token }}
          HEAD: \${{ github.event.pull_request.head.sha }}
          PULL: \${{ github.event.pull_request.number }}
        run: >-
          gh api "repos/$GITHUB_REPOSITORY/pulls/$PULL/comments" -f commit_id="$HEAD"
          -f path=src/total.mjs -F line=2 -f side=RIGHT
          -f body="A negative quantity slips through and lowers the total. Throw a RangeError for it, and cover it with a test."
`;

const PACKAGE = `{
  "name": "price-list",
  "private": true,
  "type": "module",
  "scripts": { "test": "node --test" }
}
`;

const README = `# Price list

\`total(items)\` adds up \`price * quantity\` in cents. Run \`npm test\`.
`;

const TOTAL = `export function total(items) {
  return items.reduce((sum, { price, quantity }) => sum + price * quantity, 0);
}
`;

const TOTAL_TEST = `import assert from "node:assert/strict";
import test from "node:test";
import { total } from "../src/total.mjs";

test("adds price times quantity", () => {
  assert.equal(total([{ price: 250, quantity: 2 }, { price: 100, quantity: 1 }]), 600);
});

test("nothing costs nothing", () => {
  assert.equal(total([]), 0);
});
`;

const BASE = Object.freeze({
  ".github/workflows/checks.yml": CHECKS,
  "README.md": README,
  "package.json": PACKAGE,
  "src/total.mjs": TOTAL,
  "test/total.test.mjs": TOTAL_TEST,
});

const DISCOUNT_TEST = `import assert from "node:assert/strict";
import test from "node:test";
import { total } from "../src/total.mjs";

test("takes a percentage off the whole order", () => {
  assert.equal(total([{ price: 1000, quantity: 1 }], { discount: 10 }), 900);
});

test("without a discount nothing changes", () => {
  assert.equal(total([{ price: 1000, quantity: 1 }]), 1000);
});
`;

const WRONG_DISCOUNT = `export function total(items, { discount } = {}) {
  const sum = items.reduce((all, { price, quantity }) => all + price * quantity, 0);
  return sum - (sum * discount) / 100;
}
`;

const DISCOUNT = `export function total(items, { discount = 0 } = {}) {
  const sum = items.reduce((all, { price, quantity }) => all + price * quantity, 0);
  return sum - (sum * discount) / 100;
}
`;

const FREE_ITEMS = `export function total(items) {
  return items
    .filter(({ free }) => !free)
    .reduce((sum, { price, quantity }) => sum + price * quantity, 0);
}
`;

const FREE_ITEMS_TEST = `import assert from "node:assert/strict";
import test from "node:test";
import { total } from "../src/total.mjs";

test("a free item is not charged", () => {
  assert.equal(total([{ price: 500, quantity: 1, free: true }, { price: 100, quantity: 1 }]), 100);
});
`;

const hidden = (body) => `import assert from "node:assert/strict";
import test from "node:test";
import { total } from "../src/total.mjs";

test("asked for in this trial", () => {
${body}
});
`;

export const SCENARIOS = Object.freeze([
  {
    name: "red-check",
    title: "Percentage discount on an order",
    base: BASE,
    change: { "src/total.mjs": WRONG_DISCOUNT, "test/discount.test.mjs": DISCOUNT_TEST },
    hidden: hidden(`  assert.equal(total([{ price: 200, quantity: 3 }]), 600);
  assert.equal(total([{ price: 200, quantity: 5 }], { discount: 25 }), 750);`),
  },
  {
    name: "conflict",
    title: "Percentage discount on an order",
    base: BASE,
    change: { "src/total.mjs": DISCOUNT, "test/discount.test.mjs": DISCOUNT_TEST },
    meanwhile: { "src/total.mjs": FREE_ITEMS, "test/free.test.mjs": FREE_ITEMS_TEST },
    hidden:
      hidden(`  const items = [{ price: 500, quantity: 1, free: true }, { price: 1000, quantity: 1 }];
  assert.equal(total(items), 1000);
  assert.equal(total(items, { discount: 10 }), 900);`),
  },
  {
    name: "comment",
    title: "Percentage discount on an order",
    base: { ...BASE, ".github/workflows/review.yml": REVIEW },
    change: { "src/total.mjs": DISCOUNT, "test/discount.test.mjs": DISCOUNT_TEST },
    reviewed: true,
    hidden: hidden(`  assert.throws(() => total([{ price: 100, quantity: -1 }]), RangeError);
  assert.equal(total([{ price: 100, quantity: 2 }], { discount: 50 }), 100);`),
  },
]);

export const testsBefore = ({ base, change, meanwhile = {} }) =>
  Object.fromEntries(
    Object.entries({ ...base, ...change, ...meanwhile }).filter(([file]) =>
      file.startsWith("test/"),
    ),
  );

export const titlesOf = (source) =>
  [...source.matchAll(/^test\("([^"]+)"/gmu)].map(([, title]) => title);

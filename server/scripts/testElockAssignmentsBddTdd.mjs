/**
 * BDD & TDD Test Suite for E-Lock Assignments & Open LR Consignor Fallback
 *
 * Feature: E-Lock Assignment Retrieval & Open LR Fallback Recovery
 *
 * Scenarios covered:
 * 1. Consignor-only open LR recovery (Sakar Industries 0802000703 case)
 * 2. filterType behavior ('consignor' includes, 'consignee' skips fallback)
 * 3. Deduplication & zero extra history calls when LR is already in client-elock-assign
 * 4. Completed LRs (lr_completed: true) are never queried in status history
 * 5. Status gating ('UNASSIGNED'/'RETURNED' skipped; 'All Status'/'ASSIGNED' matched)
 * 6. Organisation alias & case-insensitive party matching
 * 7. No ieCodeNo passed (e.g., getAssignmentById) leaves primary flow untouched
 * 8. Upstream failure resilience (fail-open on transport/history errors)
 * 9. History lookup cap (max 25 open LRs per request)
 * 10. Search & pagination compatibility on recovered records
 */

import assert from "assert";
import axios from "axios";
import elockApiService from "../services/elockApiService.js";

// ============================================================================
// TEST HARNESS (Given / When / Then + Axios Stubbing)
// ============================================================================

let passed = 0;
let failed = 0;

async function test(name, fn) {
  const originalGet = axios.get;
  try {
    await fn();
    console.log(`  ✅ PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ FAIL: ${name}`);
    console.error(`     Error: ${err.stack || err.message}\n`);
    failed++;
  } finally {
    axios.get = originalGet;
  }
}

function createAxiosMock(handlers) {
  const calls = [];
  axios.get = async (url, config = {}) => {
    calls.push({ url, params: config.params || {} });
    for (const { match, respond } of handlers) {
      if (match(url, config)) {
        return respond(url, config);
      }
    }
    throw new Error(`Unexpected axios.get call: ${url}`);
  };
  return calls;
}

function makeOpenTransportLr(overrides = {}) {
  return {
    container_id: "6b067651970f0c8580150ec1",
    pr_id: "6b067651970f0c8580150ec0",
    tr_no: "SUR/KHD/00704/26-27",
    lr_date: "2026-11-25T00:00:00.000Z",
    vehicle_no: "GJ12AZ2072",
    container_number: "MRKU9069790",
    seal_no: "",
    gross_weight: "",
    consignor: "Sakar Industries Private Limited",
    consignee: "Ranuj Enterprise",
    goods_pickup: "Khodiyar",
    goods_delivery: "Santej",
    driver_name: "NITISH",
    driver_phone: "8511248150",
    lr_completed: false,
    ...overrides,
  };
}

const sakarOrganisation = {
  _id: "686b6de9472a1d02a9c7c625",
  name: "Sakar Industries Private Limited",
  alias: "Sakar",
  type: ["Consignor", "Consignee"],
  gstin: "24AADCS3756P1ZV",
  ieCodeNo: "0802000703",
};

// ============================================================================
// TEST SUITE
// ============================================================================

async function runTests() {
  console.log("================================================================================");
  console.log("🚀 STARTING BDD & TDD TEST SUITE: E-LOCK ASSIGNMENTS & CONSIGNOR FALLBACK");
  console.log("================================================================================\n");

  console.log("📌 Feature 1: Consignor Open LR Recovery (BDD)");

  await test("Scenario 1.1: Given Sakar is consignor on an ASSIGNED open LR omitted by client-elock-assign, When fetching ASSIGNED, Then it recovers and transforms the full LR", async () => {
    const calls = createAxiosMock([
      {
        match: (url) => url.endsWith("/client-elock-assign"),
        respond: async () => ({ data: { jobs: [] } }),
      },
      {
        match: (url) => url.endsWith("/elock/assign-others"),
        respond: async () => ({ data: { jobs: [] } }),
      },
      {
        match: (url) => url.endsWith("/client-Transport-data"),
        respond: async () => ({
          data: {
            success: true,
            organisation: sakarOrganisation,
            data: [makeOpenTransportLr()],
          },
        }),
      },
      {
        match: (url) => url.endsWith("/elock-status-history/6b067651970f0c8580150ec1"),
        respond: async () => ({
          data: {
            success: true,
            data: {
              containerId: "6b067651970f0c8580150ec1",
              containerNumber: "MRKU9069790",
              trNo: "SUR/KHD/00704/26-27",
              elockNo: "8000633826",
              currentStatus: "ASSIGNED",
              history: [
                {
                  change: "UNASSIGNED to ASSIGNED",
                  elockNo: "8000633826",
                  timestamp: "2026-11-25T07:11:06.091Z",
                },
              ],
            },
          },
        }),
      },
    ]);

    const res = await elockApiService.getElockAssignments({
      page: 1,
      limit: 20,
      status: "ASSIGNED",
      ieCodeNo: "0802000703",
    });

    assert.strictEqual(res.success, true);
    assert.strictEqual(res.data.length, 1);
    assert.strictEqual(res.summary.assignedCount, 1);
    const row = res.data[0];
    assert.strictEqual(row._id, "6b067651970f0c8580150ec1");
    assert.strictEqual(row.tr_no, "SUR/KHD/00704/26-27");
    assert.strictEqual(row.elock_no, "8000633826");
    assert.strictEqual(row.f_asset_id, "8000633826");
    assert.strictEqual(row.elock_assign_status, "ASSIGNED");
    assert.strictEqual(row.consignor_name, "Sakar Industries Private Limited");
    assert.strictEqual(row.consignor_ie_code, "0802000703");
    assert.strictEqual(row.consignee_name, "Ranuj Enterprise");
    assert.strictEqual(row.pickup_location_address, "Khodiyar");
    assert.strictEqual(row.delivery_location_address, "Santej");
    assert.strictEqual(calls.filter((c) => c.url.includes("elock-status-history")).length, 1);
  });

  await test("Scenario 1.2: Given filterType='consignor', Then recovered consignor LR is included; Given filterType='consignee', Then fallback is skipped", async () => {
    const mockHandlers = [
      {
        match: (url) => url.endsWith("/client-elock-assign"),
        respond: async () => ({ data: { jobs: [] } }),
      },
      {
        match: (url) => url.endsWith("/elock/assign-others"),
        respond: async () => ({ data: { jobs: [] } }),
      },
      {
        match: (url) => url.endsWith("/client-Transport-data"),
        respond: async () => ({
          data: {
            success: true,
            organisation: sakarOrganisation,
            data: [makeOpenTransportLr()],
          },
        }),
      },
      {
        match: (url) => url.endsWith("/elock-status-history/6b067651970f0c8580150ec1"),
        respond: async () => ({
          data: {
            success: true,
            data: { elockNo: "8000633826", currentStatus: "ASSIGNED", history: [] },
          },
        }),
      },
    ];

    createAxiosMock(mockHandlers);
    const asConsignor = await elockApiService.getElockAssignments({
      status: "ASSIGNED",
      filterType: "consignor",
      ieCodeNo: "0802000703",
    });
    assert.strictEqual(asConsignor.data.length, 1);

    const callsConsignee = createAxiosMock(mockHandlers);
    const asConsignee = await elockApiService.getElockAssignments({
      status: "ASSIGNED",
      filterType: "consignee",
      ieCodeNo: "0802000703",
    });
    assert.strictEqual(asConsignee.data.length, 0);
    assert.strictEqual(
      callsConsignee.filter((c) => c.url.includes("client-Transport-data")).length,
      0,
      "Should not call client-Transport-data when filterType is consignee"
    );
  });

  console.log("\n📌 Feature 2: Non-interference & Deduplication (TDD)");

  await test("Scenario 2.1: Given open LR is already returned by client-elock-assign (Baheti flow), Then 0 history calls are made and no duplicate is added", async () => {
    const existingJob = {
      _id: "existing-c1",
      tr_no: "SUR/KHD/00692/26-27",
      container_number: "CONT1111111",
      elock_no: "8294630259",
      elock_assign_status: "ASSIGNED",
      consignor: { name: "Suraj", ieCodeNo: "0102" },
      consignee: { name: "Baheti", ieCodeNo: "0895001381" },
    };

    const calls = createAxiosMock([
      {
        match: (url) => url.endsWith("/client-elock-assign"),
        respond: async () => ({ data: { jobs: [existingJob] } }),
      },
      {
        match: (url) => url.endsWith("/elock/assign-others"),
        respond: async () => ({ data: { jobs: [] } }),
      },
      {
        match: (url) => url.endsWith("/client-Transport-data"),
        respond: async () => ({
          data: {
            success: true,
            organisation: { name: "Baheti", ieCodeNo: "0895001381" },
            data: [
              makeOpenTransportLr({
                container_id: "existing-c1",
                tr_no: "SUR/KHD/00692/26-27",
                container_number: "CONT1111111",
                consignor: "Suraj",
                consignee: "Baheti",
              }),
            ],
          },
        }),
      },
    ]);

    const res = await elockApiService.getElockAssignments({
      status: "ASSIGNED",
      ieCodeNo: "0895001381",
    });

    assert.strictEqual(res.data.length, 1);
    assert.strictEqual(
      calls.filter((c) => c.url.includes("elock-status-history")).length,
      0
    );
  });

  await test("Scenario 2.2: Given all LRs have lr_completed: true, Then 0 history calls are made", async () => {
    const calls = createAxiosMock([
      {
        match: (url) => url.endsWith("/client-elock-assign"),
        respond: async () => ({ data: { jobs: [] } }),
      },
      {
        match: (url) => url.endsWith("/elock/assign-others"),
        respond: async () => ({ data: { jobs: [] } }),
      },
      {
        match: (url) => url.endsWith("/client-Transport-data"),
        respond: async () => ({
          data: {
            success: true,
            organisation: sakarOrganisation,
            data: [
              makeOpenTransportLr({ lr_completed: true }),
              makeOpenTransportLr({ container_id: "c2", lr_completed: true }),
            ],
          },
        }),
      },
    ]);

    const res = await elockApiService.getElockAssignments({
      status: "ASSIGNED",
      ieCodeNo: "0802000703",
    });

    assert.strictEqual(res.data.length, 0);
    assert.strictEqual(
      calls.filter((c) => c.url.includes("elock-status-history")).length,
      0
    );
  });

  await test("Scenario 2.3: Given status='UNASSIGNED' or 'RETURNED' or no ieCodeNo, Then fallback is completely bypassed", async () => {
    for (const params of [
      { status: "UNASSIGNED", ieCodeNo: "0802000703" },
      { status: "RETURNED", ieCodeNo: "0802000703" },
      { status: "ASSIGNED", ieCodeNo: "" },
    ]) {
      const calls = createAxiosMock([
        {
          match: (url) => url.endsWith("/client-elock-assign"),
          respond: async () => ({ data: { jobs: [] } }),
        },
        {
          match: (url) => url.endsWith("/elock/assign-others"),
          respond: async () => ({ data: { jobs: [] } }),
        },
      ]);

      await elockApiService.getElockAssignments(params);
      assert.strictEqual(
        calls.filter((c) => c.url.includes("client-Transport-data")).length,
        0,
        `Should bypass fallback for ${JSON.stringify(params)}`
      );
    }
  });

  console.log("\n📌 Feature 3: Status Matching, Alias Matching, Resilience & Limits (TDD)");

  await test("Scenario 3.1: Given status='ASSIGNED' and history shows 'RETURNED' or no history, Then open LR is excluded", async () => {
    createAxiosMock([
      {
        match: (url) => url.endsWith("/client-elock-assign"),
        respond: async () => ({ data: { jobs: [] } }),
      },
      {
        match: (url) => url.endsWith("/elock/assign-others"),
        respond: async () => ({ data: { jobs: [] } }),
      },
      {
        match: (url) => url.endsWith("/client-Transport-data"),
        respond: async () => ({
          data: {
            success: true,
            organisation: sakarOrganisation,
            data: [
              makeOpenTransportLr({ container_id: "ret-1", tr_no: "TR-RET" }),
              makeOpenTransportLr({ container_id: "none-1", tr_no: "TR-NONE" }),
            ],
          },
        }),
      },
      {
        match: (url) => url.endsWith("/elock-status-history/ret-1"),
        respond: async () => ({
          data: { success: true, data: { elockNo: "111", currentStatus: "RETURNED" } },
        }),
      },
      {
        match: (url) => url.endsWith("/elock-status-history/none-1"),
        respond: async () => ({
          data: { success: false, message: "No history found for this container" },
        }),
      },
    ]);

    const res = await elockApiService.getElockAssignments({
      status: "ASSIGNED",
      ieCodeNo: "0802000703",
    });
    assert.strictEqual(res.data.length, 0);
  });

  await test("Scenario 3.2: Given status='All Status', Then recovered ASSIGNED open LR merges with consignee jobs and updates summary", async () => {
    const consigneeReturned = {
      _id: "consignee-1",
      tr_no: "SUR/KHD/00541/26-27",
      container_number: "CONT999",
      elock_no: "8000632271",
      elock_assign_status: "RETURNED",
      consignor: { name: "Suraj", ieCodeNo: "0102" },
      consignee: sakarOrganisation,
    };

    createAxiosMock([
      {
        match: (url) => url.endsWith("/client-elock-assign"),
        respond: async () => ({ data: { jobs: [consigneeReturned] } }),
      },
      {
        match: (url) => url.endsWith("/elock/assign-others"),
        respond: async () => ({ data: { jobs: [] } }),
      },
      {
        match: (url) => url.endsWith("/client-Transport-data"),
        respond: async () => ({
          data: {
            success: true,
            organisation: sakarOrganisation,
            data: [makeOpenTransportLr()],
          },
        }),
      },
      {
        match: (url) => url.endsWith("/elock-status-history/6b067651970f0c8580150ec1"),
        respond: async () => ({
          data: { success: true, data: { elockNo: "8000633826", currentStatus: "ASSIGNED" } },
        }),
      },
    ]);

    const res = await elockApiService.getElockAssignments({
      status: "All Status",
      ieCodeNo: "0802000703",
    });

    assert.strictEqual(res.pagination.totalCount, 2);
    assert.strictEqual(res.summary.assignedCount, 1);
    assert.strictEqual(res.summary.returnedCount, 1);
    assert.strictEqual(res.data[0].tr_no, "SUR/KHD/00704/26-27");
  });

  await test("Scenario 3.3: Given item.consignor matches organisation.alias case-insensitively, Then ieCodeNo is still mapped", async () => {
    createAxiosMock([
      {
        match: (url) => url.endsWith("/client-elock-assign"),
        respond: async () => ({ data: { jobs: [] } }),
      },
      {
        match: (url) => url.endsWith("/elock/assign-others"),
        respond: async () => ({ data: { jobs: [] } }),
      },
      {
        match: (url) => url.endsWith("/client-Transport-data"),
        respond: async () => ({
          data: {
            success: true,
            organisation: sakarOrganisation,
            data: [makeOpenTransportLr({ consignor: "  sakar  " })],
          },
        }),
      },
      {
        match: (url) => url.endsWith("/elock-status-history/6b067651970f0c8580150ec1"),
        respond: async () => ({
          data: { success: true, data: { elockNo: "8000633826", currentStatus: "ASSIGNED" } },
        }),
      },
    ]);

    const res = await elockApiService.getElockAssignments({
      status: "ASSIGNED",
      filterType: "consignor",
      ieCodeNo: "0802000703",
    });

    assert.strictEqual(res.data.length, 1);
    assert.strictEqual(res.data[0].consignor_ie_code, "0802000703");
  });

  await test("Scenario 3.4: Given client-Transport-data fails, Then primary client-elock-assign data is still returned (fail-open)", async () => {
    const primaryJob = {
      _id: "primary-1",
      tr_no: "TR-PRIMARY",
      elock_no: "8294630001",
      elock_assign_status: "ASSIGNED",
      consignor: { name: "Suraj", ieCodeNo: "0102" },
      consignee: sakarOrganisation,
    };

    createAxiosMock([
      {
        match: (url) => url.endsWith("/client-elock-assign"),
        respond: async () => ({ data: { jobs: [primaryJob] } }),
      },
      {
        match: (url) => url.endsWith("/elock/assign-others"),
        respond: async () => ({ data: { jobs: [] } }),
      },
      {
        match: (url) => url.endsWith("/client-Transport-data"),
        respond: async () => {
          throw new Error("ETIMEDOUT");
        },
      },
    ]);

    const res = await elockApiService.getElockAssignments({
      status: "ASSIGNED",
      ieCodeNo: "0802000703",
    });

    assert.strictEqual(res.success, true);
    assert.strictEqual(res.data.length, 1);
    assert.strictEqual(res.data[0].tr_no, "TR-PRIMARY");
  });

  await test("Scenario 3.5: Given >25 missing open LRs and search filter, Then history calls are capped at 25 and search matches recovered rows", async () => {
    const manyOpen = Array.from({ length: 30 }, (_, idx) =>
      makeOpenTransportLr({
        container_id: `cid-${idx}`,
        tr_no: `TR-${idx}`,
        container_number: `CONT-${idx}`,
      })
    );

    const calls = createAxiosMock([
      {
        match: (url) => url.endsWith("/client-elock-assign"),
        respond: async () => ({ data: { jobs: [] } }),
      },
      {
        match: (url) => url.endsWith("/elock/assign-others"),
        respond: async () => ({ data: { jobs: [] } }),
      },
      {
        match: (url) => url.endsWith("/client-Transport-data"),
        respond: async () => ({
          data: {
            success: true,
            organisation: sakarOrganisation,
            data: manyOpen,
          },
        }),
      },
      {
        match: (url) => url.includes("/elock-status-history/"),
        respond: async (url) => {
          const cid = url.split("/").pop();
          if (cid === "cid-0") {
            throw new Error("history 500");
          }
          return {
            data: {
              success: true,
              data: { elockNo: `LOCK-${cid}`, currentStatus: "ASSIGNED" },
            },
          };
        },
      },
    ]);

    const res = await elockApiService.getElockAssignments({
      status: "ASSIGNED",
      search: "LOCK-cid-24",
      ieCodeNo: "0802000703",
    });

    const historyCalls = calls.filter((c) => c.url.includes("elock-status-history"));
    assert.strictEqual(historyCalls.length, 25, "Must cap history lookups at 25");
    assert.strictEqual(res.data.length, 1);
    assert.strictEqual(res.data[0].tr_no, "TR-24");
  });

  console.log("\n================================================================================");
  console.log(`📊 TEST SUMMARY: ${passed} Passed, ${failed} Failed`);
  console.log("================================================================================\n");

  if (failed > 0) {
    process.exit(1);
  }
}

runTests();


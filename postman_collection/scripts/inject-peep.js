const fs = require("fs");

const { collectionFile } = require("./collectionFile");
const FILE = collectionFile();
const collection = JSON.parse(fs.readFileSync(FILE, "utf8"));

const adminPanel = collection.item.find((i) => i.name === "Admin Panel");
if (!adminPanel) throw new Error("Admin Panel folder not found");

const upsertVar = (key, value) => {
  if (!collection.variable) collection.variable = [];
  const existing = collection.variable.find((entry) => entry.key === key);
  if (existing) {
    if (value !== undefined && (existing.value === "" || existing.value == null)) {
      existing.value = value;
    }
    return;
  }
  collection.variable.push({ key, value: value ?? "", type: "string" });
};

const testOk = {
  listen: "test",
  script: {
    type: "text/javascript",
    exec: ['pm.test("OK", () => pm.expect(pm.response.code).to.be.oneOf([200, 201]));'],
  },
};

const saveId = (varName, status = 200) => ({
  listen: "test",
  script: {
    type: "text/javascript",
    exec: [
      `pm.test("OK", () => pm.response.to.have.status(${status}));`,
      "const json = pm.response.json();",
      `if (json.data && json.data._id) pm.collectionVariables.set("${varName}", json.data._id);`,
      "if (json.data && json.data.residentId) pm.collectionVariables.set(\"residentId\", String(json.data.residentId));",
      "if (json.data && json.data.floorPlanId) pm.collectionVariables.set(\"floorPlanId\", String(json.data.floorPlanId));",
    ],
  },
});

const orgHeader = [{ key: "x-org-id", value: "{{organizationId}}" }];

const req = (name, method, pathParts, { body, query, test, header, description } = {}) => ({
  name,
  event: [test || testOk],
  request: {
    method,
    header: header || [],
    body: body
      ? {
          mode: "raw",
          raw: JSON.stringify(body, null, 2),
          options: { raw: { language: "json" } },
        }
      : undefined,
    url: {
      raw: `{{url}}${pathParts.join("/")}${query ? `?${query}` : ""}`,
      host: ["{{url}}"],
      path: pathParts,
      ...(query
        ? {
            query: query.split("&").map((pair) => {
              const [key, value] = pair.split("=");
              return { key, value };
            }),
          }
        : {}),
    },
    description: description || "",
  },
  response: [],
});

const saveQuestionId = {
  listen: "test",
  script: {
    type: "text/javascript",
    exec: [
      'pm.test("OK", () => pm.expect(pm.response.code).to.be.oneOf([200, 201]));',
      "const json = pm.response.json();",
      'if (json.data && json.data._id) pm.collectionVariables.set("peepQuestionId", String(json.data._id));',
      "if (Array.isArray(json.data) && json.data.length) {",
      '  const custom = json.data.find((row) => row.source === "custom") || json.data[0];',
      '  if (custom && custom._id) pm.collectionVariables.set("peepQuestionId", String(custom._id));',
      "}",
    ],
  },
};

const questionsFolder = {
  name: "PEEP questions",
  item: [
    req(
      "list peep questions",
      "GET",
      ["admin", "organizations", "{{organizationId}}", "peep-questions"],
      {
        query: "includeInactive=false",
        test: saveQuestionId,
        description:
          "Active PEEP form for staff. First call seeds 14 system questions. Use includeInactive=true to see deactivated ones.",
      }
    ),
    req(
      "list peep questions including inactive",
      "GET",
      ["admin", "organizations", "{{organizationId}}", "peep-questions"],
      { query: "includeInactive=true", test: saveQuestionId }
    ),
    req(
      "save peep questions",
      "PUT",
      ["admin", "organizations", "{{organizationId}}", "peep-questions"],
      {
        body: {
          questions: [
            {
              key: "mobilityEquipment",
              prompt: "Mobility Equipment Used",
              type: "multiSelect",
              required: false,
              sortOrder: 4,
              allowOther: true,
              active: true,
              options: [
                { key: "none", label: "None", score: 0 },
                { key: "wheelchair", label: "Wheelchair", score: 1 },
              ],
            },
          ],
        },
        test: saveQuestionId,
        description:
          "Owner/SM replace the ordered question set. System keys stay; omitted custom questions are deactivated if already answered.",
      }
    ),
    req(
      "create peep question",
      "POST",
      ["admin", "organizations", "{{organizationId}}", "peep-questions"],
      {
        body: {
          prompt: "Night-time evacuation notes",
          type: "text",
          required: false,
          sortOrder: 15,
          allowOther: false,
        },
        test: saveQuestionId,
      }
    ),
    req(
      "update peep question",
      "PATCH",
      [
        "admin",
        "organizations",
        "{{organizationId}}",
        "peep-questions",
        "{{peepQuestionId}}",
      ],
      {
        body: {
          prompt: "Night-time evacuation notes (updated)",
          type: "text",
          required: false,
          sortOrder: 15,
        },
      }
    ),
    req(
      "delete peep question",
      "DELETE",
      [
        "admin",
        "organizations",
        "{{organizationId}}",
        "peep-questions",
        "{{peepQuestionId}}",
      ]
    ),
  ],
};

const peepFolder = {
  name: "PEEP records",
  item: [
    req(
      "peep floor summary",
      "GET",
      ["admin", "organizations", "{{organizationId}}", "peep-floor-summary"],
      { query: "branchId={{branchId}}" }
    ),
    req(
      "list peep records",
      "GET",
      ["admin", "organizations", "{{organizationId}}", "peep-records"],
      {
        query: "page=1&limit=10&branchId={{branchId}}&peepLevel=&keyword=",
        description: "Each row includes answersAdded (true when the questionnaire was filled).",
      }
    ),
    req(
      "create peep record",
      "POST",
      ["admin", "organizations", "{{organizationId}}", "peep-records"],
      {
        body: {
          residentId: "{{residentId}}",
          peepLevel: "high",
          status: "draft",
          zone: "Ground floor east",
          supportNeeds: "Full assistance during evacuation.",
          primaryRoute: "Main stairwell",
          secondaryRoute: "Lift lobby to rear exit",
          equipmentRequired: "Evac chair",
          responsibleStaff: "Night coordinator",
          answers: [
            {
              questionId: "{{peepQuestionId}}",
              value: "Wheelchair notes",
              otherText: "",
            },
          ],
        },
        test: saveId("peepRecordId", 201),
        description:
          "Create the resident PEEP. answers[] is optional. Run list peep questions first so peepQuestionId is set.",
      }
    ),
    req(
      "get peep record by resident",
      "GET",
      [
        "admin",
        "organizations",
        "{{organizationId}}",
        "residents",
        "{{residentId}}",
        "peep-record",
      ],
      { test: saveId("peepRecordId") }
    ),
    req("get peep record", "GET", ["admin", "peep-records", "{{peepRecordId}}"], {
      header: orgHeader,
      test: saveId("peepRecordId"),
    }),
    req("update peep record", "PATCH", ["admin", "peep-records", "{{peepRecordId}}"], {
      header: orgHeader,
      body: {
        peepLevel: "medium",
        status: "completed",
        zone: "Ground floor east",
        supportNeeds: "Partial assistance on stairs.",
        answers: [
          {
            questionId: "{{peepQuestionId}}",
            value: "Updated answer",
            otherText: "",
          },
        ],
      },
      test: saveId("peepRecordId"),
      description: "Same PeepRecord. Later staff overwrite answers; answersAdded stays true.",
    }),
  ],
};

adminPanel.item = adminPanel.item.filter(
  (folder) => folder.name !== "PEEP records" && folder.name !== "PEEP questions"
);
adminPanel.item.push(questionsFolder);
adminPanel.item.push(peepFolder);

upsertVar("url", "http://localhost:6060/api/v1/");
upsertVar("token", "");
upsertVar("organizationId", "6ac72d4be20e26c247a731b3");
upsertVar("branchId", "6ac76533e20e26c247a733f5");
upsertVar("residentId", "");
upsertVar("floorPlanId", "");
upsertVar("floorPlanPinId", "");
upsertVar("peepRecordId", "");
upsertVar("peepQuestionId", "");

const patchLogin = (folder) => {
  for (const item of folder.item || []) {
    if (item.item) patchLogin(item);
    if (item.name !== "Login" || !item.event) continue;
    const test = item.event.find((e) => e.listen === "test");
    const exec = test?.script?.exec;
    if (!exec || exec.some((line) => String(line).includes("peepRecordId"))) continue;
    exec.splice(
      exec.length - 1,
      0,
      '    if (jsonData.data && jsonData.data.access && jsonData.data.access.memberships && jsonData.data.access.memberships.length) {',
      '        var membership = jsonData.data.access.memberships[0];',
      '        if (membership.organizationId) pm.collectionVariables.set("organizationId", String(membership.organizationId));',
      '        if (membership.branchId) pm.collectionVariables.set("branchId", String(membership.branchId));',
      '    }'
    );
  }
};

const appFolder = collection.item.find((i) => i.name === "App");
if (appFolder) patchLogin(appFolder);

const upsertLineHomeRequest = (folder, request) => {
  if (!folder?.item) return;
  const name = request.name;
  const exists = folder.item.some((item) => item.name === name);
  if (!exists) folder.item.push(request);
};

const adminLineHome = adminPanel.item.find((folder) => folder.name === "Line Home");
upsertLineHomeRequest(
  adminLineHome,
  req(
    "my team today checked in",
    "GET",
    ["admin", "organizations", "{{organizationId}}", "line-home", "today"],
    { query: "tab=checkedIn&page=1&limit=20" }
  )
);

fs.writeFileSync(FILE, `${JSON.stringify(collection, null, 2)}\n`);
console.log("PEEP questions + PEEP records injected; Line Home checked-in added if missing");

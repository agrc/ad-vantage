import { afterEach, describe, expect, it } from "vitest";
import {
  applyColumnVisibility,
  applyFrozenColumns,
  applyRowVisibility,
  applyStickyHeaderPosition,
  CONFIGURABLE_SUMMARY_LABELS,
  getPrimaryAndSummaryBodyRows,
  getSummaryRowLabel,
  getSummaryRowLabels,
  prepareGridForFrozenColumns,
} from "./column-layout";
import { getColumnLayout } from "./grid-alignment";

describe("applyStickyHeaderPosition", () => {
  afterEach(() => {
    document.getElementById("adv-sticky-header-styles")?.remove();
    document.body.replaceChildren();
  });

  it("restores sticky positioning without replacing native offsets or header nodes", () => {
    const header = document.createElement("div");
    header.dataset.qa = "stickyTableGrid";
    header.style.cssText =
      "position: inherit; top: 290px; z-index: 9; overflow: hidden;";
    header.innerHTML =
      "<table><thead><tr><th>Daily Activity<!-- Angular hook --></th></tr></thead></table>";
    document.body.appendChild(header);
    const row = header.querySelector<HTMLElement>("tr")!;
    const cell = row.firstElementChild!;
    const hook = cell.lastChild;
    const nativeStyles = header.getAttribute("style");

    applyStickyHeaderPosition(row);
    applyStickyHeaderPosition(row);

    expect(header.classList).toContain("adv-sticky-header");
    expect(header.getAttribute("style")).toBe(nativeStyles);
    expect(row.firstElementChild).toBe(cell);
    expect(cell.lastChild).toBe(hook);
    const styles = document.querySelectorAll<HTMLStyleElement>(
      "#adv-sticky-header-styles",
    );
    expect(styles).toHaveLength(1);
    const rule = styles[0].sheet!.cssRules[0] as CSSStyleRule;
    expect(rule.selectorText).toBe(".adv-sticky-header");
    expect(rule.style.getPropertyValue("position")).toBe("sticky");
    expect(rule.style.getPropertyPriority("position")).toBe("important");
  });

  it("leaves grids without a native sticky header unchanged", () => {
    const row = document.createElement("tr");

    applyStickyHeaderPosition(null);
    applyStickyHeaderPosition(row);

    expect(row.className).toBe("");
    expect(document.getElementById("adv-sticky-header-styles")).toBeNull();
  });

  it.each(["sticky", "fixed", "relative", "static", ""])(
    "does not override native positioning %j",
    (position) => {
      const header = document.createElement("div");
      header.dataset.qa = "stickyTableGrid";
      header.style.position = position;
      header.innerHTML = "<table><thead><tr></tr></thead></table>";
      const row = header.querySelector<HTMLElement>("tr")!;

      applyStickyHeaderPosition(row);

      expect(header.classList).not.toContain("adv-sticky-header");
      expect(header.style.position).toBe(position);
      expect(document.getElementById("adv-sticky-header-styles")).toBeNull();
    },
  );

  it("releases and reapplies the workaround when native inline positioning changes", async () => {
    const header = document.createElement("div");
    header.dataset.qa = "stickyTableGrid";
    header.style.cssText = "position: inherit; top: 290px;";
    header.innerHTML = "<table><thead><tr></tr></thead></table>";
    document.body.appendChild(header);
    const row = header.querySelector<HTMLElement>("tr")!;
    applyStickyHeaderPosition(row);
    expect(header.classList).toContain("adv-sticky-header");

    header.style.position = "fixed";
    await Promise.resolve();
    expect(header.classList).not.toContain("adv-sticky-header");
    expect(header.style.position).toBe("fixed");

    header.style.position = "inherit";
    await Promise.resolve();
    expect(header.classList).toContain("adv-sticky-header");
    expect(header.style.top).toBe("290px");

    header.style.removeProperty("position");
    await Promise.resolve();
    expect(header.classList).not.toContain("adv-sticky-header");
  });
});

function createGrid(): HTMLTableElement {
  const table = document.createElement("table");
  table.innerHTML = `
    <thead>
      <tr>
        <th data-qa="DLY_ACTV_CD">Daily Activity</th>
        <th><span data-qa-id="grid.headerCellTitle">Mon 07/27</span></th>
        <th><span data-qa-id="grid.headerCellTitle">Tue 07/28</span></th>
      </tr>
    </thead>
    <tbody>
      <tr data-row="entry"><td>Task</td><td>1</td><td>2</td></tr>
      <tr data-row="summary"><td colspan="2">Total Hours</td><td>3</td></tr>
      <tr data-row="detail"><td colspan="3"><button>Detail action</button></td></tr>
    </tbody>
  `;
  return table;
}

describe("applyColumnVisibility", () => {
  it("hides columns by grouped weekday key", () => {
    const grid = createGrid();
    const headerRow = grid.querySelector<HTMLElement>("thead tr")!;

    applyColumnVisibility(grid, headerRow, ["Mon"]);

    expect(headerRow.children[1].classList).toContain("adv-hidden");
    expect(
      grid.querySelector('[data-row="entry"]')?.children[1].classList,
    ).toContain("adv-hidden");
  });

  it("contracts and restores summary colspans as preferences change", () => {
    const grid = createGrid();
    const headerRow = grid.querySelector<HTMLElement>("thead tr")!;
    const summaryCell = grid.querySelector<HTMLTableCellElement>(
      '[data-row="summary"] td',
    )!;

    applyColumnVisibility(grid, headerRow, ["DLY_ACTV_CD"]);
    expect(summaryCell.colSpan).toBe(1);
    expect(summaryCell.getAttribute("data-adv-original-colspan")).toBe("2");

    applyColumnVisibility(grid, headerRow, []);
    expect(summaryCell.colSpan).toBe(2);
    expect(summaryCell.hasAttribute("data-adv-original-colspan")).toBe(false);
  });

  it("leaves expanded detail panels visible and excludes them from body rows", () => {
    const grid = createGrid();
    const headerRow = grid.querySelector<HTMLElement>("thead tr")!;
    const detailRow = grid.querySelector<HTMLElement>('[data-row="detail"]')!;
    const detailCell = detailRow.querySelector<HTMLElement>("td")!;
    detailCell.classList.add("adv-hidden", "adv-frozen");
    detailCell.style.display = "none";

    applyColumnVisibility(grid, headerRow, ["DLY_ACTV_CD"]);

    expect(detailCell.style.display).toBe("");
    expect(detailCell.classList).not.toContain("adv-hidden");
    expect(detailCell.classList).not.toContain("adv-frozen");
    expect(getPrimaryAndSummaryBodyRows(grid, 3)).not.toContain(detailRow);
  });
});

describe("applyFrozenColumns", () => {
  it("accumulates offsets and leaves expanded detail rows unfrozen", () => {
    const grid = createGrid();
    const headerRow = grid.querySelector<HTMLElement>("thead tr")!;
    const headers = Array.from(headerRow.children) as HTMLElement[];
    headers.forEach((header, index) => {
      Object.defineProperty(header, "getBoundingClientRect", {
        value: () => ({
          width: index === 0 ? 80 : 40,
          left: index === 0 ? 0 : 80 + (index - 1) * 40,
        }),
      });
    });
    Object.defineProperty(headerRow, "getBoundingClientRect", {
      value: () => ({ left: 0 }),
    });
    headers[1].style.backgroundColor = "rgba(204, 204, 204, 0.5)";
    grid.style.backgroundColor = "rgb(238, 238, 238)";

    applyFrozenColumns(
      grid,
      headerRow,
      ["DLY_ACTV_CD", "Mon"],
      getColumnLayout(headerRow),
    );
    expect((headers[1] as HTMLElement).style.backgroundColor).toBe(
      "rgb(238, 238, 238)",
    );

    expect((headers[0] as HTMLElement).style.left).toBe("0px");
    expect((headers[1] as HTMLElement).style.left).toBe("80px");
    expect((headers[1] as HTMLElement).style.zIndex).toBe("10");
    expect(
      (headers[1] as HTMLElement).style.getPropertyPriority("background-color"),
    ).toBe("important");
    expect(
      (grid.querySelector('[data-row="entry"]')?.children[1] as HTMLElement)
        .style.left,
    ).toBe("80px");
    expect(
      (grid.querySelector('[data-row="entry"]')?.children[1] as HTMLElement)
        .style.zIndex,
    ).toBe("1");
    expect(
      grid.querySelector('[data-row="detail"] td')?.classList,
    ).not.toContain("adv-frozen");

    applyFrozenColumns(grid, headerRow, [], getColumnLayout(headerRow));
  });

  it("creates an isolated stacking context for frozen columns", () => {
    const grid = createGrid();

    prepareGridForFrozenColumns(grid);

    expect(grid.style.position).toBe("relative");
    expect(grid.style.isolation).toBe("isolate");
  });

  it("clears prior frozen offsets before applying the current layout", () => {
    const grid = createGrid();
    const headerRow = grid.querySelector<HTMLElement>("thead tr")!;
    const header = headerRow.children[0] as HTMLElement;
    header.classList.add("adv-frozen");
    header.style.left = "240px";
    header.style.position = "sticky";

    applyFrozenColumns(grid, headerRow, [], []);

    expect(header.classList).not.toContain("adv-frozen");
    expect(header.style.left).toBe("");
    expect(header.style.position).toBe("");
  });

  it("uses only frozen column widths when calculating offsets", () => {
    const grid = createGrid();
    const headerRow = grid.querySelector<HTMLElement>("thead tr")!;
    const headers = Array.from(headerRow.children) as HTMLElement[];

    applyFrozenColumns(
      grid,
      headerRow,
      ["DLY_ACTV_CD", "Tue"],
      [
        { index: 1, width: 80, left: 0 },
        { index: 2, width: 40, left: 80 },
        { index: 3, width: 40, left: 120 },
      ],
    );

    expect(headers[0].style.left).toBe("0px");
    expect(headers[2].style.left).toBe("80px");
  });
});

describe("getSummaryRowLabel", () => {
  it("extracts label from cell with plain text", () => {
    const tr = document.createElement("tr");
    tr.innerHTML = "<td>Total Hours</td><td>40:00</td>";

    expect(getSummaryRowLabel(tr)).toBe("Total Hours");
  });

  it("extracts label from cell with bold element", () => {
    const tr = document.createElement("tr");
    tr.innerHTML = "<td><strong>Scheduled Hours</strong></td><td>40:00</td>";

    expect(getSummaryRowLabel(tr)).toBe("Scheduled Hours");
  });

  it("returns undefined for non-summary rows", () => {
    const tr = document.createElement("tr");
    tr.innerHTML = "<td>Regular Task</td><td>8:00</td>";

    expect(getSummaryRowLabel(tr)).toBeUndefined();
  });
});

describe("applyRowVisibility", () => {
  function createSummaryGrid(): HTMLTableElement {
    const table = document.createElement("table");
    table.innerHTML = `
      <tbody role="rowgroup">
        <tr class="css-1w5lrs3 " role="row" id="tableDataRow.1" tabindex="0" aria-label="Record 1">
          <td role="gridcell" class="css-10mbh1e">Task 1</td>
          <td class="css-11n6kl" role="gridcell">8:00</td>
        </tr>
        <tr class="css-18zmpij">
          <td class="css-gy1gdu" colspan="2"><b>Total Hours</b></td>
          <td class="css-1gcr4h8">38:00</td>
        </tr>
        <tr class="" style="">
          <td class="css-og9nz1" colspan="3"><b>Scheduled Hours</b></td>
          <td class="css-1gcr4h8">40:00</td>
        </tr>
      </tbody>
    `;

    return table;
  }

  it("hides rows whose labels are in hiddenRowLabels and restores them when removed", () => {
    const grid = createSummaryGrid();
    const rows = grid.querySelectorAll<HTMLElement>("tbody tr");
    const totalRow = rows[1];
    const scheduledRow = rows[2];

    applyRowVisibility(grid, ["Scheduled Hours"]);

    expect(scheduledRow.style.display).toBe("none");
    expect(scheduledRow.classList).toContain("adv-hidden-row");
    expect(totalRow.style.display).toBe("");
    expect(totalRow.classList).not.toContain("adv-hidden-row");
    expect(totalRow.style.borderBottomStyle).toBe("none");

    applyRowVisibility(grid, []);

    expect(scheduledRow.style.display).toBe("");
    expect(scheduledRow.classList).not.toContain("adv-hidden-row");
    expect(totalRow.style.borderBottomStyle).toBe("");
  });
});

describe("getSummaryRowLabels", () => {
  it("collects unique summary row labels from table body and footer", () => {
    const table = document.createElement("table");
    table.innerHTML = `
      <tbody>
        <tr data-row="entry"><td>Task 1</td><td>8:00</td></tr>
        <tr data-row="scheduled"><td><strong>Scheduled Hours</strong></td><td>40:00</td></tr>
      </tbody>
      <tfoot>
        <tr data-row="total"><td><strong>Total Hours</strong></td><td>38:00</td></tr>
      </tfoot>
    `;

    expect(getSummaryRowLabels(table)).toEqual(["Scheduled Hours", "Total Hours"]);
  });

  it("identifies configurable summary row labels", () => {
    expect(Array.from(CONFIGURABLE_SUMMARY_LABELS)).toEqual(["Scheduled Hours"]);
  });
});

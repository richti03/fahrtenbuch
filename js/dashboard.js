import { formatTripLabel } from "./fahrten.js";
import { formatMoney, formatNumber } from "./tanken.js";

let charts = [];

export function monthsBefore(date, months) {
  const lastDay = new Date(date.getFullYear(), date.getMonth() - months + 1, 0);
  lastDay.setDate(Math.min(date.getDate(), lastDay.getDate()));
  return lastDay;
}

export function renderDashboard(data) {
  const currency = data.einstellungen.waehrung;
  const { trips, fuels } = filterPeriod(data);
  document.querySelector("#dashboardEmpty").hidden = trips.length > 0 || fuels.length > 0;
  const totalKm = sum(trips, "kilometer");
  const totalLiters = sum(trips, "verbrauchteLiter");
  const stats = [
    ["Gesamtkilometer", `${formatNumber(totalKm, 1)} km`],
    ["Anzahl Fahrten", trips.length],
    ["Durchschnittsverbrauch", `${formatNumber(totalKm ? totalLiters / totalKm * 100 : 0, 1)} L/100 km`],
    ["Verbrauchte Liter", `${formatNumber(totalLiters)} L`],
    ["Fahrtkosten insgesamt", formatMoney(sum(trips, "kosten"), currency)],
    ["Getankte Liter", `${formatNumber(sum(fuels, "liter"))} L`],
    ["Kraftstoffausgaben", formatMoney(sum(fuels, "gesamtpreis"), currency)],
  ];
  document.querySelector("#statsGrid").innerHTML = stats.map(([label, value]) => `<article class="stat"><span>${label}</span><strong>${value}</strong></article>`).join("");
  renderCharts(trips, fuels, currency);
}

function renderCharts(trips, fuels, currency) {
  charts.forEach(chart => chart.destroy());
  charts = [];
  const series = [
    { id: "kmChart", key: "kilometer", label: "Strecke", unit: "km", color: "--accent" },
    { id: "literChart", key: "verbrauchteLiter", label: "Verbrauch", unit: "L", color: "--warn" },
    { id: "costChart", key: "kosten", label: "Kosten", unit: currency, color: "--danger" },
    { id: "avgChart", key: "verbrauchPro100km", label: "Verbrauch", unit: "L/100 km", color: "--accent-2" },
  ];
  const labels = trips.map(formatTripLabel);
  for (const metric of series) {
    const canvas = document.getElementById(metric.id);
    const panel = canvas.closest(".panel");
    panel.hidden = !trips.length || !window.Chart;
    panel.onclick = panel.hidden ? null : () => openComparison(labels, trips, series, metric);
    if (panel.hidden) continue;
    charts.push(createChart(canvas, labels, trips, [metric]));
  }

  const price = document.getElementById("priceChart");
  const panel = price.closest(".panel");
  panel.hidden = !fuels.length || !window.Chart;
  if (!panel.hidden) {
    charts.push(createChart(price, fuels.map(t => t.id), fuels, [
      { key: "preisProLiter", label: "Preis", unit: currency + "/L", color: "--accent-2" },
    ]));
  }
}

function openComparison(labels, trips, series, primary) {
  const dialog = document.getElementById("chartDialog");
  const controls = document.getElementById("chartSeries");
  const selected = new Set([primary]);
  let chart;
  function redraw() {
    chart?.destroy();
    chart = createChart(document.getElementById("comparisonChart"), labels, trips, [...selected], true);
  }
  controls.replaceChildren();
  for (const metric of series) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = metric.label + " (" + metric.unit + ")";
    button.style.setProperty("--series", "var(" + metric.color + ")");
    button.disabled = metric === primary;
    button.setAttribute("aria-pressed", String(selected.has(metric)));
    button.onclick = () => {
      if (selected.has(metric)) selected.delete(metric);
      else selected.add(metric);
      button.setAttribute("aria-pressed", String(selected.has(metric)));
      redraw();
    };
    controls.append(button);
  }
  dialog.onclose = () => {
    chart?.destroy();
    controls.replaceChildren();
    dialog.onclose = null;
  };
  dialog.showModal();
  redraw();
}

function filterPeriod(data) {
  const from = document.querySelector("#chartFrom")?.value || "";
  const to = document.querySelector("#chartTo")?.value || "";
  return {
    trips: data.fahrten.filter((fahrt) => !fahrt.istKorrektur)
      .filter((fahrt) => !from || fahrt.datum >= from)
      .filter((fahrt) => !to || fahrt.datum <= to)
      .sort((a, b) => a.datum.localeCompare(b.datum) || a.index - b.index),
    fuels: [...data.tankvorgaenge]
      .filter((tank) => !from || tank.datum >= from)
      .filter((tank) => !to || tank.datum <= to)
      .sort((a, b) => a.datum.localeCompare(b.datum) || a.index - b.index),
  };
}

function createChart(canvas, labels, records, series, comparison = false) {
  const styles = getComputedStyle(document.body);
  const scales = { x: { ticks: { maxRotation: 30, color: styles.getPropertyValue("--muted") } } };
  const datasets = series.map(({ key, label, unit, color }, index) => {
    const axis = "y" + index;
    const ink = styles.getPropertyValue(color).trim();
    scales[axis] = {
      type: "linear", position: index % 2 ? "right" : "left",
      beginAtZero: false, grace: "8%",
      grid: { drawOnChartArea: index === 0 },
      ticks: { color: ink, maxTicksLimit: 8 },
      title: { display: context => comparison && context.chart.width >= 540, text: unit, color: ink },
    };
    return {
      yAxisID: axis, label: label + " (" + unit + ")", data: records.map(item => item[key]),
      cubicInterpolationMode: "monotone",
      borderColor: ink, backgroundColor: ink, borderWidth: 2, pointRadius: labels.length > 80 ? 0 : 2,
    };
  });
  return new Chart(canvas, {
    type: "line", data: { labels, datasets },
    options: {
      responsive: true, maintainAspectRatio: false, scales,
      interaction: { mode: "index", intersect: false },
      plugins: { legend: { display: false } },
    },
  });
}

const sum = (items, key) => items.reduce((total, item) => total + (Number(item[key]) || 0), 0);

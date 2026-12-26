// Synthetic presentation fixtures. These are NOT ledger entries or business records.
export const periods = {
  "This month": {
    label: "December 2026",
    revenue: 86400,
    gross: 41800,
    net: 23600,
    expenses: 18200,
    cash: 32750,
    receivables: 12400,
    payables: 8650,
    chart: [
      ["01 Dec", 8, 7],
      ["05 Dec", 12, 9],
      ["10 Dec", 10, 8],
      ["15 Dec", 18, 12],
      ["20 Dec", 16, 11],
      ["24 Dec", 22.4, 15.8],
    ],
    bottles: 8640,
    yield: 96.2,
  },
  "Last month": {
    label: "November 2026",
    revenue: 72800,
    gross: 35100,
    net: 18400,
    expenses: 16700,
    cash: 26900,
    receivables: 9800,
    payables: 7100,
    chart: [
      ["01 Nov", 7, 5],
      ["05 Nov", 9, 7],
      ["10 Nov", 12, 9],
      ["15 Nov", 13, 10],
      ["20 Nov", 14, 11],
      ["30 Nov", 17.8, 12.4],
    ],
    bottles: 7280,
    yield: 94.8,
  },
};
export type Period = keyof typeof periods;
export const transactions = [
  {
    id: "DEMO-1048",
    date: "2026-12-24",
    name: "Osu Fresh Market",
    detail: "Wholesale · 240 bottles",
    method: "Bank transfer",
    amount: 2880,
    status: "Received",
  },
  {
    id: "DEMO-1047",
    date: "2026-12-23",
    name: "Cane supply · Nsawam",
    detail: "Raw materials",
    method: "Mobile money",
    amount: -1450,
    status: "Paid",
  },
  {
    id: "DEMO-1046",
    date: "2026-12-22",
    name: "Green Basket Accra",
    detail: "Wholesale · 180 bottles",
    method: "Bank transfer",
    amount: 2160,
    status: "Outstanding",
  },
  {
    id: "DEMO-1045",
    date: "2026-12-21",
    name: "Factory shop",
    detail: "Retail · 64 bottles",
    method: "Cash",
    amount: 960,
    status: "Received",
  },
  {
    id: "DEMO-1010",
    date: "2026-11-28",
    name: "Demo November customer",
    detail: "Wholesale · 120 bottles",
    method: "Bank transfer",
    amount: 1440,
    status: "Received",
  },
];
export function filteredTransactions(period: Period, search = "") {
  return transactions.filter(
    (t) =>
      t.date.startsWith(period === "This month" ? "2026-12" : "2026-11") &&
      `${t.name} ${t.id} ${t.method}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
}
export const money = (n: number) =>
  new Intl.NumberFormat("en-GH", {
    style: "currency",
    currency: "GHS",
    maximumFractionDigits: 0,
  }).format(n);

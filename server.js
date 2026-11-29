import express from "express";
import cors from "cors";
import { createServer } from "node:http";
import { Server } from "socket.io";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, { cors: { origin: "*" } });
const PORT = process.env.PORT || 3001;
const DB_DIR = path.join(__dirname, "data");
const DB_FILE = path.join(DB_DIR, "db.json");

app.use(cors());
app.use(express.json({ limit: "1mb" }));

const seed = {
  menu: [
    { id:"m1", name:"SERVA Smash Burger", category:"Main Course", description:"Beef patty, cheddar, lettuce, house sauce.", price:48000, emoji:"🍔", available:true },
    { id:"m2", name:"Creamy Mushroom Pasta", category:"Main Course", description:"Creamy sauce, mushroom, parmesan.", price:42000, emoji:"🍝", available:true },
    { id:"m3", name:"Chicken Katsu Rice", category:"Main Course", description:"Crispy chicken, rice, sesame sauce.", price:39000, emoji:"🍛", available:true },
    { id:"m4", name:"Crispy French Fries", category:"Side Dish", description:"Golden fries with signature seasoning.", price:22000, emoji:"🍟", available:true },
    { id:"m5", name:"Garden Salad", category:"Side Dish", description:"Fresh greens, tomato, citrus dressing.", price:26000, emoji:"🥗", available:true },
    { id:"m6", name:"Iced Lychee Tea", category:"Beverage", description:"Fresh tea with lychee.", price:18000, emoji:"🧋", available:true },
    { id:"m7", name:"Classic Lemonade", category:"Beverage", description:"Lemon, mint, and sparkling water.", price:16000, emoji:"🍋", available:true },
    { id:"m8", name:"Butter Croissant", category:"Dessert", description:"Flaky pastry, baked daily.", price:20000, emoji:"🥐", available:true }
  ],
  orders: [],
  settings: { taxRate: 0.10, serviceRate: 0.05, restaurantName: "SERVA Kitchen" }
};

function readDB() {
  try {
    if (!fs.existsSync(DB_FILE)) {
      fs.mkdirSync(DB_DIR, { recursive: true });
      fs.writeFileSync(DB_FILE, JSON.stringify(seed, null, 2));
    }
    return JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  } catch (error) {
    console.error("Database read failed:", error);
    return structuredClone(seed);
  }
}
function writeDB(db) {
  fs.mkdirSync(DB_DIR, { recursive: true });
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}
function publicSnapshot() {
  const db = readDB();
  return { menu: db.menu, orders: db.orders, settings: db.settings };
}
function emitUpdate(event = "data:updated", payload = publicSnapshot()) {
  io.emit(event, payload);
  io.emit("data:updated", publicSnapshot());
}
const makeId = () => `SV-${Date.now().toString().slice(-7)}-${Math.floor(Math.random()*90+10)}`;

app.get("/api/health", (_req, res) => res.json({ ok:true, service:"SERVA API" }));
app.get("/api/bootstrap", (_req, res) => res.json(publicSnapshot()));
app.get("/api/orders", (_req, res) => {
  const { orders } = readDB();
  res.json(orders.sort((a,b) => new Date(b.createdAt)-new Date(a.createdAt)));
});
app.post("/api/orders", (req, res) => {
  const { customerName, source="customer", table="Takeaway", notes="", items=[] } = req.body || {};
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ error:"Pesanan masih kosong." });
  const db = readDB();
  const normalized = items.map(item => {
    const menuItem = db.menu.find(m => m.id === item.menuId && m.available);
    if (!menuItem) throw new Error("Ada menu yang tidak tersedia.");
    const qty = Math.max(1, Math.min(99, Number(item.qty) || 1));
    return { menuId:menuItem.id, name:menuItem.name, emoji:menuItem.emoji, price:menuItem.price, qty, note:String(item.note || "").slice(0,240) };
  });
  const subtotal = normalized.reduce((sum,item) => sum + item.price*item.qty, 0);
  const service = Math.round(subtotal * db.settings.serviceRate);
  const tax = Math.round((subtotal + service) * db.settings.taxRate);
  const order = {
    id:makeId(), customerName:String(customerName || "Guest").slice(0,80),
    source, table:String(table || "Takeaway"), notes:String(notes || "").slice(0,500),
    items:normalized, subtotal, service, tax, total:subtotal+service+tax,
    status:"new", paymentStatus:"unpaid", paymentMethod:null,
    createdAt:new Date().toISOString(), updatedAt:new Date().toISOString()
  };
  db.orders.push(order); writeDB(db);
  io.emit("order:new", order); emitUpdate();
  res.status(201).json(order);
});
app.patch("/api/orders/:id/status", (req,res) => {
  const allowed = ["new","preparing","ready","served","completed","cancelled"];
  const db = readDB(); const order = db.orders.find(o => o.id === req.params.id);
  if (!order) return res.status(404).json({ error:"Pesanan tidak ditemukan." });
  if (!allowed.includes(req.body.status)) return res.status(400).json({ error:"Status tidak valid." });
  order.status=req.body.status; order.updatedAt=new Date().toISOString();
  writeDB(db); io.emit("order:status", order); emitUpdate();
  res.json(order);
});
app.patch("/api/orders/:id/payment", (req,res) => {
  const methods=["cash","qris","debit","transfer"];
  const db=readDB(); const order=db.orders.find(o=>o.id===req.params.id);
  if(!order) return res.status(404).json({error:"Pesanan tidak ditemukan."});
  if(!methods.includes(req.body.method)) return res.status(400).json({error:"Metode pembayaran tidak valid."});
  order.paymentStatus="paid"; order.paymentMethod=req.body.method; order.paidAt=new Date().toISOString(); order.updatedAt=new Date().toISOString();
  writeDB(db); io.emit("payment:updated",order); emitUpdate();
  res.json(order);
});
app.patch("/api/menu/:id", (req,res) => {
  const db=readDB(); const item=db.menu.find(m=>m.id===req.params.id);
  if(!item) return res.status(404).json({error:"Menu tidak ditemukan."});
  if(typeof req.body.available==="boolean") item.available=req.body.available;
  if(typeof req.body.price==="number" && req.body.price>=0) item.price=Math.round(req.body.price);
  writeDB(db); emitUpdate(); res.json(item);
});
app.post("/api/menu", (req,res) => {
  const {name,category,description,price,emoji="🍽️"}=req.body||{};
  if(!name || !category || !Number.isFinite(Number(price))) return res.status(400).json({error:"Nama, kategori, dan harga wajib diisi."});
  const db=readDB(); const item={id:`m${Date.now()}`,name:String(name).slice(0,80),category:String(category).slice(0,40),description:String(description||"").slice(0,160),price:Number(price),emoji:String(emoji).slice(0,8),available:true};
  db.menu.push(item); writeDB(db); emitUpdate(); res.status(201).json(item);
});
app.get("/api/reports/summary", (_req,res) => {
  const {orders}=readDB(); const paid=orders.filter(o=>o.paymentStatus==="paid");
  const today=new Date().toISOString().slice(0,10);
  const todayPaid=paid.filter(o=>(o.paidAt||"").slice(0,10)===today);
  res.json({ totalOrders:orders.length, activeOrders:orders.filter(o=>!["served","completed","cancelled"].includes(o.status)).length, paidRevenue:paid.reduce((s,o)=>s+o.total,0), todayRevenue:todayPaid.reduce((s,o)=>s+o.total,0), unpaid:orders.filter(o=>o.paymentStatus==="unpaid" && o.status!=="cancelled").length });
});
io.on("connection", socket => { socket.emit("data:updated", publicSnapshot()); });
httpServer.listen(PORT, () => console.log(`SERVA API running at http://localhost:${PORT}`));
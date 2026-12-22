
const express = require("express");

const app = express();

const PORT = 3000;

// Middleware per leggere dati JSON
app.use(express.json());

// Prima rotta di prova
app.get("/", (req, res) => {
    res.send("Benvenuto nel backend di ValmoraMyTask!");
});

// Avvio del server
app.listen(PORT, () => {
    console.log(`Server avviato sulla porta ${PORT}`);
});

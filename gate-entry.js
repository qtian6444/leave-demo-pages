"use strict";
const panel=document.getElementById("adminGate"),frame=panel.querySelector("iframe");
document.getElementById("openAdminGate").onclick=()=>{frame.src="./admin-v2.html";panel.showModal()};
document.getElementById("closeAdminGate").onclick=()=>panel.close();
panel.addEventListener("close",()=>frame.removeAttribute("src"));

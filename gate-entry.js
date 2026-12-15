"use strict";
const panel=document.getElementById("adminGate"),frame=panel.querySelector("iframe");
document.getElementById("openAdminGate").onclick=()=>{frame.src="./admin-v2.html?v=6";panel.showModal()};
document.getElementById("closeAdminGate").onclick=()=>panel.close();
panel.addEventListener("close",()=>frame.removeAttribute("src"));

window.addEventListener("message",e=>{if(panel.open&&e.origin===location.origin&&e.source===frame.contentWindow&&e.data?.type==="leave-admin-ready"){location.assign("./admin-v2.html?v=6")}});
window.addEventListener("pageshow",e=>{if(e.persisted&&panel.open)panel.close()});

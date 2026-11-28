"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const webhook_1 = __importDefault(require("./webhook"));
const admin_1 = __importDefault(require("./admin"));
exports.default = { webhook: webhook_1.default, admin: admin_1.default };

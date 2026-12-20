import {evaluate} from './policy.js';
import assert from 'node:assert/strict';
for(const [name,risk,mode,want] of [['patch.apply','write','execute','allow'],['ticket.create','write','execute','confirm'],['patch.apply','write','plan','deny'],['ticket.create','write','plan','deny'],['db.query','read','execute','allow'],['db.query','read','plan','allow']] as const){const actual=evaluate({name,risk},mode).action;console.log(name,mode,actual);assert.equal(actual,want);}

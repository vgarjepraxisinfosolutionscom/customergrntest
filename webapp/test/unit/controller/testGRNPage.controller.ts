/*global QUnit*/
import Controller from "test/customergrntest/controller/testGRN.controller";

QUnit.module("testGRN Controller");

QUnit.test("I should test the testGRN controller", function (assert: Assert) {
	const oAppController = new Controller("testGRN");
	oAppController.onInit();
	assert.ok(oAppController);
});
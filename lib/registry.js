// registry.js
// Copyright 2019-2025, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
// 
// Registry API
// 
var SHELL = require("lib/shell");

// http://apidock.com/ruby/Win32/Registry/Constants
var HKCR = 0x80000000;
var HKCU = 0x80000001;
var HKLM = 0x80000002;

var STRING = 0;
var BINARY = 1;
var DWORD = 2;
var QWORD = 3;

function getProvider(computer) {
    var computer = (typeof(computer) !== "undefined") ? computer : ".";
    var reg = GetObject("winmgmts:\\\\" + computer + "\\root\\default:StdRegProv");
    return reg;
}

// Calls a StdRegProv method by name. Calling it directly on the object
// (reg.CreateKey(...)) needs the parameter "id" qualifiers, which Wine's
// wbemprox does not provide, so the call goes through ExecMethod_ instead.
// Windows accepts both forms.
function execMethod(reg, methodName, params) {
    var method = reg.Methods_.Item(methodName);
    var inparams = method.InParameters.SpawnInstance_();
    for (var name in params) {
        inparams[name] = params[name];
    }
    return reg.ExecMethod_(methodName, inparams);
}

function write(hKey, path, key, value, valType, computer) {
    var reg = getProvider(computer);

    execMethod(reg, "CreateKey", { hDefKey: hKey, sSubKeyName: path });

    if (valType == STRING)
        execMethod(reg, "SetStringValue", { hDefKey: hKey, sSubKeyName: path, sValueName: key, sValue: value });
    else if (valType == DWORD)
        execMethod(reg, "SetDWORDValue", { hDefKey: hKey, sSubKeyName: path, sValueName: key, uValue: value });
    else if (valType == QWORD)
        execMethod(reg, "SetQWORDValue", { hDefKey: hKey, sSubKeyName: path, sValueName: key, uValue: value });
    else if (valType == BINARY)
        execMethod(reg, "SetBinaryValue", { hDefKey: hKey, sSubKeyName: path, sValueName: key, uValue: value });
}

function read(hKey, path, key, valType, computer) {
	/*
    var reg = getProvider(computer);

    var methodName = "";
    if (valType == STRING)
        methodName = "GetStringValue";
    else if (valType == DWORD)
        methodName = "GetDWORDValue";
    else if (valType == QWORD)
        methodName = "GetQWORDValue";
    else if (valType == BINARY)
        methodName = "GetBinaryValue";

    if (methodName == "")
		return;

    var method = reg.Methods_.Item(methodName);
    var inparams = method.InParameters.SpawnInstance_();

    inparams.hDefKey = hKey;
    inparams.sSubKeyName = path;
    inparams.sValueName = key;

	console.log(method.Name);
	console.log(JSON.stringify(inparams));

    var outparams = reg.ExecMethod_(method.Name, inparams);
    return outparams;
	*/

	// using IPC to read registry value
	var hKeyStr = '';
	if (hKey == HKCR)
		hKeyStr = "HKCR";
	else if (hKey == HKCU)
		hKeyStr = "HKCU";
	else if (hKey == HKLM)
		hKeyStr = "HKLM";

	if (hKeyStr == '')
		return '';

	// an empty value name is the default value of the key
	var isDefault = (typeof(key) === "undefined" || key === null || key === '');
	var cmd = "reg query " + quoteArg(hKeyStr + "\\" + path) + (isDefault ? " /ve" : " /v " + quoteArg(key));

	// quoteArg() leaves nothing for cmd.exe to interpret, but it writes ^ outside the
	// quotes for names containing % or ", which the check of lib/shell.js refuses
	var shell = SHELL.create().setCharset(SHELL.CdoCharset.CdoEUC_KR).setIsPreventClear(true);
	shell.allowUnsafeOperator = /[%"]/.test(String(path)) || (!isDefault && /[%"]/.test(String(key)));

	var output = '', error = '';
	try {
		output = shell.exec(cmd);
		if (shell.exitCode !== 0)
			error = String(shell.stderr.read() || '').trim();
	} finally {
		shell.clear();
	}

	// `reg query` exits with 1 for a missing key or value and for any other error, and its
	// messages are localized, so the cause is only logged
	if (shell.exitCode !== 0) {
		console.warn("Registry.read() ->", "reg query exited with " + shell.exitCode + ":", error);
		return '';
	}

	var value = parseQueryOutput(output, isDefault ? '' : String(key));

	// English Windows prints "(value not set)" for a default value that is not set, but a
	// default REG_SZ can also hold that text. WMI tells them apart: GetStringValue fails
	// when the default value is not set. If WMI cannot answer, the result is an empty string, as before.
	if (isDefault && value === "(value not set)") {
		try {
			var stored = execMethod(getProvider(computer), "GetStringValue", { hDefKey: hKey, sSubKeyName: path, sValueName: "" });
			if (stored.ReturnValue != 0)
				return '';
			return stored.sValue === null ? '' : String(stored.sValue);
		} catch (e) {
			return '';
		}
	}
	return value;
}

// Quote an argument for a program started through SHELL.exec().
function quoteArg(s) {
	s = String(s);
	// cmd.exe ends a command at a line break, even inside quotes
	if (/[\r\n\x00]/.test(s))
		throw new Error("Registry.read() -> line breaks and NUL characters are not allowed in registry names.");
	if (/^[A-Za-z0-9_.:\\\/-]+$/.test(s))
		return s;

	// Quote for CommandLineToArgvW: double the backslashes before a double quote
	// and before the closing quote.
	var quoted = '"' + s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
	if (s.indexOf('%') < 0 && s.indexOf('"') < 0)
		return quoted;

	// Escape every cmd.exe metacharacter, including the quotes themselves, so cmd.exe
	// removes the carets and passes the quoted argument unchanged. Neither % nor "
	// is then interpreted. This works with both Windows and Wine cmd.exe.
	return quoted.replace(/[&|<>()^"%]/g, function(c) { return "^" + c; });
}

// Get the data of the value `name` (empty: the default value) in the output of `reg query`,
// or an empty string if there is none. A value line is "    <name>    <type>    <data>"
// (tabs on old Windows). The data is returned as is, spaces at its ends included.
function parseQueryOutput(output, name) {
	var lines = splitLn(String(output || ''));
	for (var i = 0; i < lines.length; i++) {
		var row = lines[i].match(/^(?: {4}|\t)(.+)$/);
		if (!row)
			continue;

		// The name may contain text that looks like a type, so it is skipped by its length.
		// The label of the default value is localized, and a name that is not ASCII may be
		// decoded with another charset: these end at the first type.
		// Under Wine the label of the default value can be empty.
		var rest = row[1], label = '.*?';
		if (name !== '' && !/[^\x00-\x7f]/.test(name)) {
			if (rest.substring(0, name.length).toLowerCase() !== name.toLowerCase())
				continue;
			rest = rest.substring(name.length);
			label = '';
		}

		var m = rest.match(new RegExp("^" + label + "(?: {4}|\\t)(REG_[A-Z_]+)(?: {4}|\\t|$)(.*)$"));
		if (m) {
			// English Windows prints "(value not set)" for a default value that is not set.
			// read() checks that text with WMI, because a default REG_SZ can hold it too.
			return m[2];
		}
	}
	return '';
}

function destroy(hKey, path, key, computer) {
    var reg = getProvider(computer);
    var loc = (key == "") ? path : path + "\\" + key;
    // DeleteKey used to be called directly, which returns its status code.
    // ExecMethod_ returns the output object, so return its ReturnValue instead.
    return execMethod(reg, "DeleteKey", { hDefKey: hKey, sSubKeyName: loc }).ReturnValue;
}

/*
// DEPRECATED
function create(hiveKey, path, key, computer) {
	console.log("Warning! Registry.create method is DEPRECATED.");

    var computer = (typeof(computer) !== "undefined") ? computer : ".";
    var sw = new ActiveXObject("WbemScripting.SWbemLocator");
    var root = sw.ConnectServer(computer, "root\\default");
    var reg = root.get("StdRegProv");

    var enumKey = reg.Methods_.Item("EnumKey");

    var inParams = enumKey.InParameters.SpawnInstance_();
    inParams.hDefKey = hiveKey;
    inParams.sSubKeyName = path;

    var outParam = reg.ExecMethod_(enumKey.Name, inParams);

    if (outParam.ReturnValue != 0)
        return false;

    if (outParam.sNames)
    {
        var subKeys = outParam.sNames.toArray();

        for (var i = 0; i < subKeys.length; ++i)
        {
            if (subkeys[i].toUpperCase() == key.toUpperCase())
                return true;
        }
    }

    var createKey = reg.Methods_.Item("CreateKey");
    var createArgs = createKey.InParameters.SpawnInstance_();
    createArgs.hDefKey = hiveKey;
    createArgs.sSubKeyName = path + "\\" + key;

    var createRet = reg.ExecMethod_(createKey.Name, createArgs);
    return createRet.returnValue == 0;
}
*/

function execFile(FN) {
    return SHELL.exec(["reg", "import", FN].join(' '));
}

exports.getProvider = getProvider;
exports.write = write;
exports.read = read;
exports.destroy = destroy;
//exports.create = create;   // DEPRECATED
exports.execFile = execFile;

exports.HKCR = HKCR;
exports.HKCU = HKCU;
exports.HKLM = HKLM;

exports.STRING = STRING;
exports.BINARY = BINARY;
exports.DWORD = DWORD;
exports.QWORD = QWORD;

exports.VERSIONINFO = "Registry Module (registry.js) version 0.2.2";
exports.global = global;
exports.require = global.require;
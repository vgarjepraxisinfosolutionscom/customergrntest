import Controller from "sap/ui/core/mvc/Controller";
import FileUploader from "sap/ui/unified/FileUploader";
import MessageBox from "sap/m/MessageBox";
import MessageStrip from "sap/m/MessageStrip";
import ODataModel from "sap/ui/model/odata/v2/ODataModel";

/**
 * @namespace test.customergrntest.controller
 */
export default class testGRN extends Controller {

    public onInit(): void {
        this._setStatus(
            "CSV File Column Order: GST Inv No.(ODN),Customer GRN Number,Customer GRN Date (DD.MM.YYYY), Billing Line Number,Billing Quantity,Customer GRN Quantity, Customer short quantity, Remark",
            "Information"
        );
    }

    // ─── File Uploader Events ─────────────────────────────────────────────────

    public onFileChange(oEvent: any): void {
        const sFileName: string = oEvent.getParameter("newValue");
        if (!sFileName) return;

        const sExt = sFileName.split(".").pop()?.toLowerCase() ?? "";
        if (sExt !== "csv") {
            MessageBox.error(`Invalid file type ".${sExt}". Please select a .csv file.`);
            (this.byId("fileUploader") as FileUploader).clear();
            return;
        }

        // Clear any previous error strip on new file selection
        this._setDateError("");
        this._setStatus(`File selected: ${sFileName}`, "Information");
    }

    public onFileTypeMismatch(oEvent: any): void {
        MessageBox.error(`Invalid file: "${oEvent.getParameter("fileName")}". Only .csv allowed.`);
    }

    public onUpload(): void {
        const oFileUploader = this.byId("fileUploader") as FileUploader;
        const oInputEl = oFileUploader.getDomRef()?.querySelector("input[type='file']") as HTMLInputElement;
        const oFile = oInputEl?.files?.[0];
        if (!oFile) {
            MessageBox.warning("Please select a CSV file before uploading.");
            return;
        }
        // Clear previous messages
        this._setDateError("");

        const oReader = new FileReader();
        oReader.onload = (e: ProgressEvent<FileReader>) => {
            let sContent = e.target?.result as string;
            sContent = sContent.replace(/^\uFEFF/, "").trim();

            if (!sContent) {
                MessageBox.error("The file is empty.");
                return;
            }
            this._uploadRecords(sContent);
        };
        oReader.readAsText(oFile);
    }
    // ─── Core Upload Logic ────────────────────────────────────────────────────
   private async _uploadRecords(sContent: string): Promise<void> {
    const oModel = this.getOwnerComponent()?.getModel() as ODataModel;
    if (!oModel) {
        MessageBox.error("OData model not found.");
        return;
    }

    const aAllLines = sContent.split(/\r?\n/).filter(line => line.trim() !== "");
    if (aAllLines.length < 2) {
        MessageBox.warning("No data rows found in the CSV file.");
        return;
    }

    // ── Step 1: Parse header row → build index map ────────────────────────
    const aHeaders = aAllLines[0].split(",").map(h => h.trim());
    const oHeaderMap: Record<string, number> = {};
    aHeaders.forEach((h, i) => { oHeaderMap[h] = i; });

    // ── Step 2: Define required CBO field ↔ CSV header mapping ───────────
    // Key   = exact column name in your CSV file
    // Value = OData/CBO entity property name
    const oFieldMap: Record<string, string> = {
        "GST Inv No.(ODN)"          : "GSTInvNoODN",
        "Customer GRN Number"       : "CustomerGRNNumber",
        "Customer GRN Date" : "CustomerGRNDate",
        "Billing Line Number"       : "BillingLineNumber",
        "Billing Quantity"          : "BillingQuantity",
        "Customer GRN Quantity"     : "CustomerGRNQuantity",
        "Customer short quantity"   : "Customershortquantity",
        "Remark"                    : "Remark"
    };

    // ── Step 3: Validate all required headers are present ────────────────
    const aMissingHeaders = Object.keys(oFieldMap).filter(
        csvHeader => oHeaderMap[csvHeader] === undefined
    );
    if (aMissingHeaders.length > 0) {
        MessageBox.error(
            `The following required column(s) are missing in your CSV:\n\n` +
            aMissingHeaders.map(h => `• "${h}"`).join("\n")
        );
        return;
    }

    // ── Step 4: Process data rows (skip header at index 0) ───────────────
    const aLines = aAllLines
        .slice(1)
        .filter((line: string) => line.replace(/,/g, "").trim() !== "");

    if (!aLines.length) {
        MessageBox.warning("No data rows found after the header.");
        return;
    }

    // Helper: get a cell value by CSV column name
    const getCell = (aCols: string[], csvHeader: string): string =>
        aCols[oHeaderMap[csvHeader]]?.trim() ?? "";

    let iSuccess         = 0;
    let iError           = 0;
    let iDuplicate       = 0;
    let iInvalidDate     = 0;
    const iTotal         = aLines.length;
    const aDuplicateRows : string[] = [];
    const aInvalidDates  : string[] = [];

    this._setStatus("Uploading records, please wait...", "Information");

    for (let i = 0; i < aLines.length; i++) {
        const aCols    = aLines[i].split(",");
        const sRawDate = getCell(aCols, "Customer GRN Date");
        const sODataDate = this._toODataDate(sRawDate);

        // ── Date Validation ───────────────────────────────────────────────
        if (!sODataDate) {
            iInvalidDate++;
            aInvalidDates.push(
                `Row ${i + 2}: "${sRawDate || "(empty)"}" — expected DD.MM.YYYY`
                //  i+2 because row 1 is header
            );
            continue;
        }

        // ── Build payload dynamically from header map ─────────────────────
        const oPayload: Record<string, string> = {};
        for (const [csvHeader, cboField] of Object.entries(oFieldMap)) {
            oPayload[cboField] =
                csvHeader === "Customer GRN Date"
                    ? sODataDate                          // already converted
                    : getCell(aCols, csvHeader);
        }

        try {
            await this._postRecord(oModel, oPayload);
            iSuccess++;
        } catch (sErr: any) {
            const sErrMsg = String(sErr);
            const bIsDuplicate =
                sErrMsg.toLowerCase().includes("same key") ||
                sErrMsg.toLowerCase().includes("already exists");

            if (bIsDuplicate) {
                iDuplicate++;
                aDuplicateRows.push(
                    `Row ${i + 2}: GSTInvNoODN="${oPayload.GSTInvNoODN}", ` +
                    `BillingLineNumber="${oPayload.BillingLineNumber}"`
                );
            } else {
                iError++;
                console.error(`Row ${i + 2} failed:`, sErrMsg);
            }
        }
    }

    // ── Error / status strips (unchanged from your original) ─────────────
    if (aInvalidDates.length > 0) {
        this._setDateError(
            `${iInvalidDate} record(s) skipped — incorrect date format (expected DD.MM.YYYY):  ` +
            aInvalidDates.join("  |  ")
        );
    }
    if (aDuplicateRows.length > 0) {
        this._setStatus(
            `⚠ ${iDuplicate} duplicate(s) skipped — already exist in CBO:  ` +
            aDuplicateRows.join("  |  "),
            "Warning"
        );
    }
    const sType = iError === 0 && iInvalidDate === 0 && iDuplicate === 0 ? "Success" : "Warning";
    this._setStatus(
        `Upload complete — ✔ ${iSuccess} succeeded  ✘ ${iError} failed  ` +
        `⚠ ${iDuplicate} duplicate  📅 ${iInvalidDate} invalid date  (Total: ${iTotal})`,
        sType
    );
    if (iSuccess > 0 && iError === 0 && iInvalidDate === 0 && iDuplicate === 0) {
        (this.byId("fileUploader") as FileUploader).clear();
    }
}

    private _postRecord(oModel: ODataModel, oPayload: object): Promise<void> {
        return new Promise((resolve, reject) => {
            oModel.create("/YY1_CUSTOMERGRN", oPayload, {
                success: () => resolve(),
                error  : (oErr: any) => reject(this._extractError(oErr))
            });
        });
    }

    // ─── Helpers ──────────────────────────────────────────────────────────────

    /**
     * Converts DD.MM.YYYY → OData v2 /Date(ms)/ format.
     * Returns null if format is invalid — used for validation.
     */
    private _toODataDate(sDate: string): string | null {
        if (!sDate) return null;

        const oDateRegex = /^(\d{2})\.(\d{2})\.(\d{4})$/;
        const oMatch = sDate.match(oDateRegex);
        if (!oMatch) return null;

        const iDay   = parseInt(oMatch[1], 10);
        const iMonth = parseInt(oMatch[2], 10) - 1;
        const iYear  = parseInt(oMatch[3], 10);

        const oDate = new Date(Date.UTC(iYear, iMonth, iDay));

        if (
            oDate.getUTCFullYear() !== iYear  ||
            oDate.getUTCMonth()    !== iMonth ||
            oDate.getUTCDate()     !== iDay
        ) {
            return null;
        }

        return `/Date(${oDate.getTime()})/`;
    }

    private _extractError(oErr: any): string {
        try {
            return JSON.parse(oErr.responseText).error.message.value;
        } catch {
            return oErr.message ?? "Unknown error";
        }
    }

    /** Updates the main upload status MessageStrip. */
    private _setStatus(sText: string, sType: "Information" | "Success" | "Warning" | "Error"): void {
        const oStrip = this.byId("uploadStatus") as MessageStrip;
        if (oStrip) {
            oStrip.setText(sText);
            oStrip.setType(sType);
            oStrip.setVisible(true);
        }
    }

    /** Shows or hides the inline date error MessageStrip. Pass empty string to hide. */
    private _setDateError(sText: string): void {
        const oStrip = this.byId("dateErrorStatus") as MessageStrip;
        if (oStrip) {
            oStrip.setVisible(!!sText);
            oStrip.setText(sText);
        }
    }
}
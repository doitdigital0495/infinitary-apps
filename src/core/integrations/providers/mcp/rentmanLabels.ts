import * as m from "@shared/i18n/messages.generated";
import type { IntegrationActionGroup } from "@shared/integrations";
import { RENTMAN_DESCRIBE, type RentmanKind, type RentmanNamedAction } from "./rentmanTable";

/** What Settings calls Rentman's actions and their groups, in the person's language. */

const RECORDS: Readonly<Record<string, () => string>> = {
  accessories: m.rentmanRecordAccessories,
  actualcontent: m.rentmanRecordActualcontent,
  alternatives: m.rentmanRecordAlternatives,
  appointmentcrew: m.rentmanRecordAppointmentcrew,
  appointments: m.rentmanRecordAppointments,
  contactpersons: m.rentmanRecordContactpersons,
  contacts: m.rentmanRecordContacts,
  contracts: m.rentmanRecordContracts,
  costs: m.rentmanRecordCosts,
  crew: m.rentmanRecordCrew,
  crewavailability: m.rentmanRecordCrewavailability,
  crewrates: m.rentmanRecordCrewrates,
  defaultfunctions: m.rentmanRecordDefaultfunctions,
  equipment: m.rentmanRecordEquipment,
  equipmentassignedserials: m.rentmanRecordEquipmentassignedserials,
  equipmentsetscontent: m.rentmanRecordEquipmentsetscontent,
  extrainputfields: m.rentmanRecordExtrainputfields,
  factorgroups: m.rentmanRecordFactorgroups,
  factors: m.rentmanRecordFactors,
  file_folders: m.rentmanRecordFileFolders,
  files: m.rentmanRecordFiles,
  folders: m.rentmanRecordFolders,
  invitations: m.rentmanRecordInvitations,
  invoicelines: m.rentmanRecordInvoicelines,
  invoices: m.rentmanRecordInvoices,
  leavemutation: m.rentmanRecordLeavemutation,
  leaverequest: m.rentmanRecordLeaverequest,
  leavetypes: m.rentmanRecordLeavetypes,
  ledgercodes: m.rentmanRecordLedgercodes,
  payments: m.rentmanRecordPayments,
  projectcrew: m.rentmanRecordProjectcrew,
  projectequipment: m.rentmanRecordProjectequipment,
  projectequipmentgroup: m.rentmanRecordProjectequipmentgroup,
  projectfunctiongroups: m.rentmanRecordProjectfunctiongroups,
  projectfunctions: m.rentmanRecordProjectfunctions,
  projectrequestequipment: m.rentmanRecordProjectrequestequipment,
  projectrequests: m.rentmanRecordProjectrequests,
  projects: m.rentmanRecordProjects,
  projectstatuses: m.rentmanRecordProjectstatuses,
  projecttemplates: m.rentmanRecordProjecttemplates,
  projecttimes: m.rentmanRecordProjecttimes,
  projecttypes: m.rentmanRecordProjecttypes,
  projectvehicles: m.rentmanRecordProjectvehicles,
  purchaseordercosts: m.rentmanRecordPurchaseordercosts,
  purchaseorderglobalcosts: m.rentmanRecordPurchaseorderglobalcosts,
  purchaseorders: m.rentmanRecordPurchaseorders,
  quotes: m.rentmanRecordQuotes,
  ratefactors: m.rentmanRecordRatefactors,
  rates: m.rentmanRecordRates,
  receivednotes: m.rentmanRecordReceivednotes,
  repairs: m.rentmanRecordRepairs,
  serialnumbers: m.rentmanRecordSerialnumbers,
  statuses: m.rentmanRecordStatuses,
  stocklocations: m.rentmanRecordStocklocations,
  stockmovements: m.rentmanRecordStockmovements,
  subprojects: m.rentmanRecordSubprojects,
  subrentalequipment: m.rentmanRecordSubrentalequipment,
  subrentalequipmentgroup: m.rentmanRecordSubrentalequipmentgroup,
  subrentals: m.rentmanRecordSubrentals,
  subtasks: m.rentmanRecordSubtasks,
  suppliers: m.rentmanRecordSuppliers,
  taskassignments: m.rentmanRecordTaskassignments,
  tasks: m.rentmanRecordTasks,
  taskstatuses: m.rentmanRecordTaskstatuses,
  taxclasses: m.rentmanRecordTaxclasses,
  taxschemas: m.rentmanRecordTaxschemas,
  timeregistration: m.rentmanRecordTimeregistration,
  timeregistrationactivities: m.rentmanRecordTimeregistrationactivities,
  vehicles: m.rentmanRecordVehicles,
  warehousestatuses: m.rentmanRecordWarehousestatuses,
};

const NAMED: Readonly<Record<string, () => string>> = {
  read_workspace: m.rentmanReadWorkspace,
  read_equipment_availability: m.rentmanReadEquipmentAvailability,
  read_projecttime_items: m.rentmanReadProjecttimeItems,
  [RENTMAN_DESCRIBE]: m.rentmanDescribeRecord,
  add_crew_custom_rate: m.rentmanAddCrewCustomRate,
  set_crew_default_rate: m.rentmanSetCrewDefaultRate,
  add_equipment_to_combination: m.rentmanAddEquipmentToCombination,
  change_projectequipment_times: m.rentmanChangeProjectequipmentTimes,
  add_equipment_to_group: m.rentmanAddEquipmentToGroup,
  change_projectfunction_times: m.rentmanChangeProjectfunctionTimes,
  create_project_from_template: m.rentmanCreateProjectFromTemplate,
  set_project_client: m.rentmanSetProjectClient,
  set_project_location: m.rentmanSetProjectLocation,
  set_project_type: m.rentmanSetProjectType,
  set_project_status: m.rentmanSetProjectStatus,
  cancel_project: m.rentmanCancelProject,
  reserve_project_equipment: m.rentmanReserveProjectEquipment,
  add_function_from_default: m.rentmanAddFunctionFromDefault,
  archive_rate: m.rentmanArchiveRate,
  unarchive_rate: m.rentmanUnarchiveRate,
  set_subproject_status: m.rentmanSetSubprojectStatus,
  set_subproject_location: m.rentmanSetSubprojectLocation,
  put_subproject_in_planning: m.rentmanPutSubprojectInPlanning,
  take_subproject_out_of_planning: m.rentmanTakeSubprojectOutOfPlanning,
  set_subproject_in_financial: m.rentmanSetSubprojectInFinancial,
  cancel_subproject: m.rentmanCancelSubproject,
};

const OF_RECORD: Readonly<
  Record<Exclude<RentmanKind, "project">, (words: { record: string }) => string>
> = {
  read: m.rentmanRead,
  create: m.rentmanCreate,
  update: m.rentmanUpdate,
  delete: m.rentmanDelete,
};

export function rentmanLabel(action: RentmanNamedAction): string {
  const { name, kind, record } = action;
  if (record !== undefined && kind !== "project")
    return OF_RECORD[kind]({ record: RECORDS[record]?.() ?? record });
  return NAMED[name]?.() ?? name;
}

export const RENTMAN_GROUPS: Readonly<
  Record<RentmanKind | "report" | "other", () => IntegrationActionGroup>
> = {
  read: () => ({ id: "read", label: m.settingsIntegrationsGroupRead() }),
  create: () => ({ id: "create", label: m.rentmanGroupCreate() }),
  update: () => ({ id: "update", label: m.rentmanGroupUpdate() }),
  project: () => ({ id: "project_operations", label: m.rentmanGroupProject() }),
  delete: () => ({ id: "delete", label: m.rentmanGroupDelete() }),
  report: () => ({ id: "report", label: m.rentmanGroupReport() }),
  other: () => ({ id: "other", label: m.rentmanGroupOther() }),
};

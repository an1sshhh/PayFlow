import { Component, OnInit, OnDestroy, ChangeDetectorRef, Input } from "@angular/core";
import { DatePipe } from "@angular/common";
import { Router } from "@angular/router";

import { AuthService } from "../shared/services/auth.service";
import {
  FormBuilder,
  FormGroup,
  Validators,
  ReactiveFormsModule,
  AbstractControl,
  ValidationErrors,
} from "@angular/forms";
import { PfIconComponent } from "../ui/icon/icon.component";
import { PfInputComponent, PfSelectComponent } from "../ui/forms";
import { PfTabsComponent } from "../ui/data";
import { PfAlertComponent, PfButtonComponent, PfSpinnerComponent, PfToastComponent } from "../ui/layout";
import { ApiService } from "../shared/services/api.service";
import { StorageService } from "../shared/services/storage.service";
import { ActivityContextService } from "../shared/services/activity-context.service";
import { PasswordStrengthComponent } from "./password-strength/password-strength.component";

const PERSONAL_ERRORS: Record<string, Record<string, string>> = {
  first_name: { required: "First name is required." },
  last_name: { required: "Last name is required." },
  company_name: {
    required: "Company name is required.",
    minlength: "Company name must be at least 2 characters long.",
  },
  contact_phone: {
    required: "Contact phone is required.",
    pattern: "Contact phone must be a valid 10-digit number.",
  },
  email_address: {
    required: "Email address is required.",
    email: "Please enter a valid email address.",
  },
  company_site: { required: "Company site is required." },
};

const PASSWORD_ERRORS = {
  currentPassword: { required: "Current password is required." },
  password: {
    required: "Password is required.",
    minlength: "Your password must be at least 12 characters long.",
    invalidPassword:
      "Password must contain at least one uppercase letter, one lowercase letter, one number, one special character, and be between 12-16 characters long.",
  },
};

@Component({
  selector: "app-profile",
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PasswordStrengthComponent,
    PfAlertComponent,
    PfButtonComponent,
    PfIconComponent,
    PfInputComponent,
    PfSelectComponent,
    PfSpinnerComponent,
    PfTabsComponent,
    PfToastComponent
  ],
  providers: [DatePipe],
  templateUrl: "./profile.component.html",
  styleUrls: ["./profile.component.scss"],
})
export class ProfileComponent implements OnInit, OnDestroy {
  /** Tab to open on (2 = Change Password), e.g. from the password-expiry banner. */
  @Input() initialTab = 0;
  /** True inside the profile dialog, which brings its own padding. */
  @Input() embedded = false;
  constructor(
    private readonly api: ApiService,
    private readonly fb: FormBuilder,
    private readonly cdr: ChangeDetectorRef,
    private readonly authService: AuthService,
    private readonly router: Router,
    private readonly storage: StorageService,
    private readonly activityContext: ActivityContextService,
    private readonly datePipe: DatePipe
  ) { }
  // Page label to restore once the profile is closed. The profile opens as a
  // modal (no route change), so without this the activity-context would keep
  // the label of the page the user was on (e.g. "Activity Logs") and profile
  // edits would be mis-attributed to that page in the activity trail.
  private previousPageLabel = "";
  logout() {
    this.authService.logout();
    setTimeout(() => {
      window.location.href = "/auth/login";
    }, 100);
  }
  errorMessages: {
    firstname: string;
    lastname: string;
    companyName: string;
    contactPhone: string;
    site: string;
  } = {
      firstname: "",
      lastname: "",
      companyName: "",
      contactPhone: "",
      site: "",
    };

  // Store timeout IDs for auto-clearing error messages
  private readonly errorTimeouts: {
    firstname?: any;
    lastname?: any;
    companyName?: any;
    contactPhone?: any;
  } = {};


  onAvatarChange(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input?.files?.[0]) {
      const file = input.files[0];
      this.isLoading = true;

      const reader = new FileReader();
      reader.onload = (e: any) => {
        // Simulate upload delay
        setTimeout(() => {
          this.user.avatar = e.target.result;
          this.avatarError = false;
          this.isLoading = false;
          this.cdr.detectChanges();
        }, 1200);
      };
      reader.readAsDataURL(file);
    }
  }

  user: any = null;
  isLoading = false;
  error: string | null = null;
  personalForm!: FormGroup;
  accountForm!: FormGroup;
  passwordForm!: FormGroup;
  passwordMsg: string | null = null;
  isPasswordStrong: boolean = false;


  //toaster
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";
  emailSettingsForm!: FormGroup;
  selectedTabIndex = 0; // Personal Information tab is active by default
  tabs = [
    { label: "Personal information" },
    { label: "Account information" },
    { label: "Change password" }
    // { label: "Email Settings" },
  ];
  languageOptions = [
    { id: "id", itemName: "Bahasa Indonesia - Indonesian" },
    { id: "msa", itemName: "Bahasa Melayu - Malay" },
    { id: "ca", itemName: "Català - Catalan" },
    { id: "cs", itemName: "Čeština - Czech" },
    { id: "da", itemName: "Dansk - Danish" },
    { id: "de", itemName: "Deutsch - German" },
    { id: "en", itemName: "English" },
    { id: "en-gb", itemName: "English UK - British English" },
    { id: "es", itemName: "Español - Spanish" },
    { id: "eu", itemName: "Euskara - Basque (beta)" },
    { id: "fil", itemName: "Filipino" },
    { id: "fr", itemName: "Français - French" },
    { id: "ga", itemName: "Gaeilge - Irish (beta)" },
    { id: "gl", itemName: "Galego - Galician (beta)" },
    { id: "hr", itemName: "Hrvatski - Croatian" },
    { id: "it", itemName: "Italiano - Italian" },
    { id: "hu", itemName: "Magyar - Hungarian" },
    { id: "nl", itemName: "Nederlands - Dutch" },
    { id: "no", itemName: "Norsk - Norwegian" },
    { id: "pl", itemName: "Polski - Polish" },
    { id: "pt", itemName: "Português - Portuguese" },
    { id: "ro", itemName: "Română - Romanian" },
    { id: "sk", itemName: "Slovenčina - Slovak" },
    { id: "fi", itemName: "Suomi - Finnish" },
    { id: "sv", itemName: "Svenska - Swedish" },
    { id: "vi", itemName: "Tiếng Việt - Vietnamese" },
    { id: "tr", itemName: "Türkçe - Turkish" },
    { id: "el", itemName: "Ελληνικά - Greek" },
    { id: "bg", itemName: "Български език - Bulgarian" },
    { id: "ru", itemName: "Русский - Russian" },
    { id: "sr", itemName: "Српски - Serbian" },
    { id: "uk", itemName: "Українська мова - Ukrainian" },
    { id: "he", itemName: "עִבְרִית - Hebrew" },
    { id: "ur", itemName: "اردو - Urdu (beta)" },
    { id: "ar", itemName: "العربية - Arabic" },
    { id: "fa", itemName: "فارسی - Persian" },
    { id: "mr", itemName: "मराठी - Marathi" },
    { id: "hi", itemName: "हिन्दी - Hindi" },
    { id: "bn", itemName: "বাংলা - Bangla" },
    { id: "gu", itemName: "ગુજરાતી - Gujarati" },
    { id: "ta", itemName: "தமிழ் - Tamil" },
    { id: "kn", itemName: "ಕನ್ನಡ - Kannada" },
    { id: "th", itemName: "ภาษาไทย - Thai" },
    { id: "ko", itemName: "한국어 - Korean" },
    { id: "ja", itemName: "日本語 - Japanese" },
    { id: "zh-cn", itemName: "简体中文 - Simplified Chinese" },
    { id: "zh-tw", itemName: "繁體中文 - Traditional Chinese" },
  ];
  timezoneOptions = [
    {
      id: "International Date Line West",
      itemName: "(GMT-11:00) International Date Line West",
    },
    { id: "Midway Island", itemName: "(GMT-11:00) Midway Island" },
    { id: "Samoa", itemName: "(GMT-11:00) Samoa" },
    { id: "Hawaii", itemName: "(GMT-10:00) Hawaii" },
    { id: "Alaska", itemName: "(GMT-08:00) Alaska" },
    {
      id: "Pacific Time (US & Canada)",
      itemName: "(GMT-07:00) Pacific Time (US & Canada)",
    },
    { id: "Tijuana", itemName: "(GMT-07:00) Tijuana" },
    { id: "Arizona", itemName: "(GMT-07:00) Arizona" },
    {
      id: "Mountain Time (US & Canada)",
      itemName: "(GMT-06:00) Mountain Time (US & Canada)",
    },
    { id: "Chihuahua", itemName: "(GMT-06:00) Chihuahua" },
    { id: "Mazatlan", itemName: "(GMT-06:00) Mazatlan" },
    { id: "Saskatchewan", itemName: "(GMT-06:00) Saskatchewan" },
    { id: "Central America", itemName: "(GMT-06:00) Central America" },
    {
      id: "Central Time (US & Canada)",
      itemName: "(GMT-05:00) Central Time (US & Canada)",
    },
    { id: "Guadalajara", itemName: "(GMT-05:00) Guadalajara" },
    { id: "Mexico City", itemName: "(GMT-05:00) Mexico City" },
    { id: "Monterrey", itemName: "(GMT-05:00) Monterrey" },
    { id: "Bogota", itemName: "(GMT-05:00) Bogota" },
    { id: "Lima", itemName: "(GMT-05:00) Lima" },
    { id: "Quito", itemName: "(GMT-05:00) Quito" },
    {
      id: "Eastern Time (US & Canada)",
      itemName: "(GMT-04:00) Eastern Time (US & Canada)",
    },
    { id: "Indiana (East)", itemName: "(GMT-04:00) Indiana (East)" },
    { id: "Caracas", itemName: "(GMT-04:00) Caracas" },
    { id: "La Paz", itemName: "(GMT-04:00) La Paz" },
    { id: "Georgetown", itemName: "(GMT-04:00) Georgetown" },
    {
      id: "Atlantic Time (Canada)",
      itemName: "(GMT-03:00) Atlantic Time (Canada)",
    },
    { id: "Santiago", itemName: "(GMT-03:00) Santiago" },
    { id: "Brasilia", itemName: "(GMT-03:00) Brasilia" },
    { id: "Buenos Aires", itemName: "(GMT-03:00) Buenos Aires" },
    { id: "Newfoundland", itemName: "(GMT-02:30) Newfoundland" },
    { id: "Greenland", itemName: "(GMT-02:00) Greenland" },
    { id: "Mid-Atlantic", itemName: "(GMT-02:00) Mid-Atlantic" },
    { id: "Cape Verde Is.", itemName: "(GMT-01:00) Cape Verde Is." },
    { id: "Azores", itemName: "(GMT) Azores" },
    { id: "Monrovia", itemName: "(GMT) Monrovia" },
    { id: "UTC", itemName: "(GMT) UTC" },
    { id: "Dublin", itemName: "(GMT+01:00) Dublin" },
    { id: "Edinburgh", itemName: "(GMT+01:00) Edinburgh" },
    { id: "Lisbon", itemName: "(GMT+01:00) Lisbon" },
    { id: "London", itemName: "(GMT+01:00) London" },
    { id: "Casablanca", itemName: "(GMT+01:00) Casablanca" },
    { id: "West Central Africa", itemName: "(GMT+01:00) West Central Africa" },
    { id: "Belgrade", itemName: "(GMT+02:00) Belgrade" },
    { id: "Bratislava", itemName: "(GMT+02:00) Bratislava" },
    { id: "Budapest", itemName: "(GMT+02:00) Budapest" },
    { id: "Ljubljana", itemName: "(GMT+02:00) Ljubljana" },
    { id: "Prague", itemName: "(GMT+02:00) Prague" },
    { id: "Sarajevo", itemName: "(GMT+02:00) Sarajevo" },
    { id: "Skopje", itemName: "(GMT+02:00) Skopje" },
    { id: "Warsaw", itemName: "(GMT+02:00) Warsaw" },
    { id: "Zagreb", itemName: "(GMT+02:00) Zagreb" },
    { id: "Brussels", itemName: "(GMT+02:00) Brussels" },
    { id: "Copenhagen", itemName: "(GMT+02:00) Copenhagen" },
    { id: "Madrid", itemName: "(GMT+02:00) Madrid" },
    { id: "Paris", itemName: "(GMT+02:00) Paris" },
    { id: "Amsterdam", itemName: "(GMT+02:00) Amsterdam" },
    { id: "Berlin", itemName: "(GMT+02:00) Berlin" },
    { id: "Bern", itemName: "(GMT+02:00) Bern" },
    { id: "Rome", itemName: "(GMT+02:00) Rome" },
    { id: "Stockholm", itemName: "(GMT+02:00) Stockholm" },
    { id: "Vienna", itemName: "(GMT+02:00) Vienna" },
    { id: "Cairo", itemName: "(GMT+02:00) Cairo" },
    { id: "Harare", itemName: "(GMT+02:00) Harare" },
    { id: "Pretoria", itemName: "(GMT+02:00) Pretoria" },
    { id: "Bucharest", itemName: "(GMT+03:00) Bucharest" },
    { id: "Helsinki", itemName: "(GMT+03:00) Helsinki" },
    { id: "Kiev", itemName: "(GMT+03:00) Kiev" },
    { id: "Kyiv", itemName: "(GMT+03:00) Kyiv" },
    { id: "Riga", itemName: "(GMT+03:00) Riga" },
    { id: "Sofia", itemName: "(GMT+03:00) Sofia" },
    { id: "Tallinn", itemName: "(GMT+03:00) Tallinn" },
    { id: "Vilnius", itemName: "(GMT+03:00) Vilnius" },
    { id: "Athens", itemName: "(GMT+03:00) Athens" },
    { id: "Istanbul", itemName: "(GMT+03:00) Istanbul" },
    { id: "Minsk", itemName: "(GMT+03:00) Minsk" },
    { id: "Jerusalem", itemName: "(GMT+03:00) Jerusalem" },
    { id: "Moscow", itemName: "(GMT+03:00) Moscow" },
    { id: "St. Petersburg", itemName: "(GMT+03:00) St. Petersburg" },
    { id: "Volgograd", itemName: "(GMT+03:00) Volgograd" },
    { id: "Kuwait", itemName: "(GMT+03:00) Kuwait" },
    { id: "Riyadh", itemName: "(GMT+03:00) Riyadh" },
    { id: "Nairobi", itemName: "(GMT+03:00) Nairobi" },
    { id: "Baghdad", itemName: "(GMT+03:00) Baghdad" },
    { id: "Abu Dhabi", itemName: "(GMT+04:00) Abu Dhabi" },
    { id: "Muscat", itemName: "(GMT+04:00) Muscat" },
    { id: "Baku", itemName: "(GMT+04:00) Baku" },
    { id: "Tbilisi", itemName: "(GMT+04:00) Tbilisi" },
    { id: "Yerevan", itemName: "(GMT+04:00) Yerevan" },
    { id: "Tehran", itemName: "(GMT+04:30) Tehran" },
    { id: "Kabul", itemName: "(GMT+04:30) Kabul" },
    { id: "Ekaterinburg", itemName: "(GMT+05:00) Ekaterinburg" },
    { id: "Islamabad", itemName: "(GMT+05:00) Islamabad" },
    { id: "Karachi", itemName: "(GMT+05:00) Karachi" },
    { id: "Tashkent", itemName: "(GMT+05:00) Tashkent" },
    { id: "Chennai", itemName: "(GMT+05:30) Chennai" },
    { id: "Kolkata", itemName: "(GMT+05:30) Kolkata" },
    { id: "Mumbai", itemName: "(GMT+05:30) Mumbai" },
    { id: "New Delhi", itemName: "(GMT+05:30) New Delhi" },
    { id: "Sri Jayawardenepura", itemName: "(GMT+05:30) Sri Jayawardenepura" },
    { id: "Kathmandu", itemName: "(GMT+05:45) Kathmandu" },
    { id: "Astana", itemName: "(GMT+06:00) Astana" },
    { id: "Dhaka", itemName: "(GMT+06:00) Dhaka" },
    { id: "Almaty", itemName: "(GMT+06:00) Almaty" },
    { id: "Urumqi", itemName: "(GMT+06:00) Urumqi" },
    { id: "Rangoon", itemName: "(GMT+06:30) Rangoon" },
    { id: "Novosibirsk", itemName: "(GMT+07:00) Novosibirsk" },
    { id: "Bangkok", itemName: "(GMT+07:00) Bangkok" },
    { id: "Hanoi", itemName: "(GMT+07:00) Hanoi" },
    { id: "Jakarta", itemName: "(GMT+07:00) Jakarta" },
    { id: "Krasnoyarsk", itemName: "(GMT+07:00) Krasnoyarsk" },
    { id: "Beijing", itemName: "(GMT+08:00) Beijing" },
    { id: "Chongqing", itemName: "(GMT+08:00) Chongqing" },
    { id: "Hong Kong", itemName: "(GMT+08:00) Hong Kong" },
    { id: "Kuala Lumpur", itemName: "(GMT+08:00) Kuala Lumpur" },
    { id: "Singapore", itemName: "(GMT+08:00) Singapore" },
    { id: "Taipei", itemName: "(GMT+08:00) Taipei" },
    { id: "Perth", itemName: "(GMT+08:00) Perth" },
    { id: "Irkutsk", itemName: "(GMT+08:00) Irkutsk" },
    { id: "Ulaan Bataar", itemName: "(GMT+08:00) Ulaan Bataar" },
    { id: "Seoul", itemName: "(GMT+09:00) Seoul" },
    { id: "Osaka", itemName: "(GMT+09:00) Osaka" },
    { id: "Sapporo", itemName: "(GMT+09:00) Sapporo" },
    { id: "Tokyo", itemName: "(GMT+09:00) Tokyo" },
    { id: "Yakutsk", itemName: "(GMT+09:00) Yakutsk" },
    { id: "Darwin", itemName: "(GMT+09:30) Darwin" },
    { id: "Adelaide", itemName: "(GMT+09:30) Adelaide" },
    { id: "Canberra", itemName: "(GMT+10:00) Canberra" },
    { id: "Melbourne", itemName: "(GMT+10:00) Melbourne" },
    { id: "Sydney", itemName: "(GMT+10:00) Sydney" },
    { id: "Brisbane", itemName: "(GMT+10:00) Brisbane" },
    { id: "Hobart", itemName: "(GMT+10:00) Hobart" },
    { id: "Vladivostok", itemName: "(GMT+10:00) Vladivostok" },
    { id: "Guam", itemName: "(GMT+10:00) Guam" },
    { id: "Port Moresby", itemName: "(GMT+10:00) Port Moresby" },
    { id: "Solomon Is.", itemName: "(GMT+10:00) Solomon Is." },
    { id: "Magadan", itemName: "(GMT+11:00) Magadan" },
    { id: "New Caledonia", itemName: "(GMT+11:00) New Caledonia" },
    { id: "Fiji", itemName: "(GMT+12:00) Fiji" },
    { id: "Kamchatka", itemName: "(GMT+12:00) Kamchatka" },
    { id: "Marshall Is.", itemName: "(GMT+12:00) Marshall Is." },
    { id: "Auckland", itemName: "(GMT+12:00) Auckland" },
    { id: "Wellington", itemName: "(GMT+12:00) Wellington" },
    { id: "Nuku'alofa", itemName: "(GMT+13:00) Nuku'alofa" },
  ];
  avatarError = false;
  readonly refusedPatterns = ["{", "}", "\\[", "\\]"];
  fetchRoleLabel(roleId: string) {
    this.api
      .post<any>("/base/find/data/byid", {
        id: roleId,
        fields: ["_id", "name", "desc"],
        model: "role",
      })
      .subscribe({
        next: (res) => {
          this.user.role = (res as any)?.name || "";
          this.initForms();
          this.cdr.detectChanges();
        },
        error: () => {
          this.user.role = "";
          this.initForms();
          this.isLoading = false;
          this.cdr.detectChanges();
        }, complete: () => {
          this.isLoading = false;
          this.cdr.detectChanges();
        }
      });
  }

  initForms() {
    this.personalForm = this.createPersonalForm();
    this.accountForm = this.createAccountForm();
    this.passwordForm = this.createPasswordForm();
    this.emailSettingsForm = this.createEmailSettingsForm();
    this.cdr.detectChanges();
  }

  private createPersonalForm(): FormGroup {
    return this.fb.group({
      first_name: [this.user?.firstName || "", Validators.required],
      last_name: [this.user?.lastName || "", Validators.required],
      company_name: [
        this.user?.companyName || "",
        [Validators.required, Validators.minLength(2)],
      ],
      contact_phone: [
        this.user?.phone || "",
        [Validators.required, Validators.pattern(/^[0-9]{10}$/)], // NOSONAR
      ],
      email_address: [{
        value: this.user?.email || "",
        disabled: true
      }, [Validators.required, Validators.email]],
      company_site: [this.user?.companySite || "", Validators.required],
    });
  }

  private createAccountForm(): FormGroup {
    const usernameValue = this.extractUsername();
    return this.fb.group({
      username: [usernameValue, Validators.required],
      email: [{ value: this.user?.email || "", disabled: true }, [Validators.required, Validators.email]],
      language: [this.user?.language || "English"],
      timeZone: [this.user?.timeZone || "IST"],
      communicationEmail: [this.user?.communication?.email || false],
      communicationSMS: [this.user?.communication?.sms || false],
      communicationPhone: [this.user?.communication?.phone || false],
    });
  }

  private createPasswordForm(): FormGroup {
    return this.fb.group({
      currentPassword: [this.user?.currentPassword || "", Validators.required],
      password: [
        "",
        [Validators.required, Validators.minLength(12), this.passwordValidator],
      ],
      cPassword: ["", Validators.required],
    });
  }

  private createEmailSettingsForm(): FormGroup {
    return this.fb.group({
      emailNotification: [this.user?.emailSettings?.emailNotification || false],
      sendCopyToPersonalEmail: [
        this.user?.emailSettings?.sendCopyToPersonalEmail || false,
      ],
      youHaveNewNotifications: [
        this.user?.emailSettings?.activityRelatesEmail
          ?.youHaveNewNotifications || false,
      ],
      youAreSentADirectMessage: [
        this.user?.emailSettings?.activityRelatesEmail
          ?.youAreSentADirectMessage || false,
      ],
      someoneAddsYouAsAsAConnection: [
        this.user?.emailSettings?.activityRelatesEmail
          ?.someoneAddsYouAsAsAConnection || false,
      ],
      uponNewOrder: [
        this.user?.emailSettings?.activityRelatesEmail?.uponNewOrder || false,
      ],
      newMembershipApproval: [
        this.user?.emailSettings?.activityRelatesEmail?.newMembershipApproval ||
        false,
      ],
      memberRegistration: [
        this.user?.emailSettings?.activityRelatesEmail?.memberRegistration ||
        false,
      ],
      newsAboutKeenthemesProductsAndFeatureUpdates: [
        this.user?.emailSettings?.updatesFromKeenthemes
          ?.newsAboutKeenthemesProductsAndFeatureUpdates || false,
      ],
      tipsOnGettingMoreOutOfKeen: [
        this.user?.emailSettings?.updatesFromKeenthemes
          ?.tipsOnGettingMoreOutOfKeen || false,
      ],
      thingsYouMissedSindeYouLastLoggedIntoKeen: [
        this.user?.emailSettings?.updatesFromKeenthemes
          ?.thingsYouMissedSindeYouLastLoggedIntoKeen || false,
      ],
      newsAboutMetronicOnPartnerProductsAndOtherServices: [
        this.user?.emailSettings?.updatesFromKeenthemes
          ?.newsAboutMetronicOnPartnerProductsAndOtherServices || false,
      ],
      tipsOnMetronicBusinessProducts: [
        this.user?.emailSettings?.updatesFromKeenthemes
          ?.tipsOnMetronicBusinessProducts || false,
      ],
    });
  }

  private extractUsername(): string {
    if (this.user?.username?.trim()) {
      return this.user.username;
    }
    let usernameValue = this.user?.firstName || "";
    if (this.user?.lastName) {
      usernameValue += " " + this.user.lastName;
    }
    return usernameValue;
  }
  ngOnInit() {
    // Attribute any activity performed in this section to the Profile module.
    // The profile renders inside a modal without a route navigation, so the
    // activity context must be set explicitly (and restored on destroy).
    this.previousPageLabel = this.activityContext.getPageLabel();
    this.activityContext.setPageLabel("Profile");
    this.fetchUser(this.initialTab);
  }

  ngOnDestroy() {
    // Restore the label of the page the user came from so subsequent actions on
    // that page are still attributed correctly once the profile is closed. Only
    // restore if no newer navigation has since taken over the label (e.g. the
    // user navigated while the modal was open — the new page's label must win).
    if (this.activityContext.getPageLabel() === "Profile") {
      this.activityContext.setPageLabel(this.previousPageLabel);
    }
    // Clean up all pending timeouts to prevent memory leaks
    Object.keys(this.errorTimeouts).forEach(key => {
      if (this.errorTimeouts[key as keyof typeof this.errorTimeouts]) {
        clearTimeout(this.errorTimeouts[key as keyof typeof this.errorTimeouts]);
      }
    });
  }

  fetchUser(indexTab: number) {
    this.isLoading = true;
    this.selectedTabIndex = indexTab;

    const userId = this.getUserIdFromStorage();

    // Fetch main profile data
    this.api.get<any>("user_management/get_profile").subscribe({
      next: (res) => {
        const data = res.data || {};
        this.user = this.buildUserFromProfileData(data, userId);

        // Fetch account info for username, language, timeZone, communication
        this.fetchAccountInfo(data);
      },
      error: (err) => {
        this.handleFetchError(err);
      },
    });
  }

  private getUserIdFromStorage(): string {
    const currentUserStr = localStorage.getItem("currentUser");
    if (!currentUserStr) {
      return "";
    }

    try {
      const currentUser = JSON.parse(currentUserStr);
      return currentUser?._id || currentUser?.id || "";
    } catch (e) { // NOSONAR
      console.error("Could not parse currentUser from localStorage:", e);
      return "";
    }
  }

  private buildUserFromProfileData(data: any, userId: string): any {
    return {
      id: data._id || data.id || userId,
      firstName: data.name ? data.name.split(" ")[0] : "",
      lastName: data.name ? data.name.split(" ").slice(1).join(" ") : "",
      companyName: data.company_name || "",
      companySite: data.company_site || "",
      phone: data.phone_no || "",
      email: data.email || "",
      role: "",
      avatar: this.extractAvatarData(data),
      currentPassword: data.current_password || "",
      previousLoginAt: data.previousLoginAt || null,
    };
  }

  /**
   * The login before the current one — never the current session's own login
   * time, since showing that would defeat the intrusion-detection purpose.
   */
  get lastLoginDisplay(): string {
    if (!this.user) {
      return "—";
    }
    if (!this.user.previousLoginAt) {
      return "First login";
    }
    return this.datePipe.transform(this.user.previousLoginAt, "dd MMM yyyy, hh:mm a") || "—";
  }

  private extractAvatarData(data: any): string | null {
    return (data.avatar?.data && data.avatar?.contentType)
      ? `data:${data.avatar.contentType};base64,${data.avatar.data}`
      : null;
  }

  private fetchAccountInfo(profileData: any): void {
    this.api.get<any>("user_management/get_accountinfo").subscribe({
      next: (accRes) => {
        this.updateUserAccountInfo(accRes.data || {}, profileData);
        this.handleRoleInitialization(profileData.role);
      },
      error: () => {
        this.setDefaultAccountInfo();
        this.handleRoleInitialization(profileData.role);
      },
    });
  }

  private updateUserAccountInfo(acc: any, profileData: any): void {
    const defaultUsername = this.extractDefaultUsername(profileData.name);
    this.user.username = acc.username || defaultUsername;
    this.user.language = acc.language || "English";
    this.user.timeZone = acc.timeZone || "IST";
    this.user.communication = acc.communication || {
      email: false,
      sms: false,
      phone: false,
    };
  }

  private extractDefaultUsername(name: string): string {
    if (!name) {
      return "";
    }

    if (name.trim()) {
      return name;
    }

    const nameParts = name.split(" ");
    let defaultUsername = nameParts[0];
    if (nameParts.length > 1) {
      defaultUsername += " " + nameParts.slice(1).join(" ");
    }
    return defaultUsername;
  }

  private setDefaultAccountInfo(): void {
    this.user.username = "";
    this.user.language = "English";
    this.user.timeZone = "IST";
    this.user.communication = {
      email: false,
      sms: false,
      phone: false,
    };
  }

  private handleRoleInitialization(role: string): void {
    if (role && role !== "admin") {
      this.fetchRoleLabel(role);
    } else {
      this.user.role = "Admin";
      this.initForms();
      this.isLoading = false;
      this.cdr.detectChanges();
    }
  }

  private handleFetchError(err: any): void {
    this.error = err.message || "Failed to load user data";
    this.showErrorToast(err.message || "Failed to load user data");
    this.isLoading = false;
    this.cdr.detectChanges();
  }

  selectTab(index: number) {
    this.selectedTabIndex = index;
    this.cdr.detectChanges();
  }

  savePersonal() {
    // Mark all fields as touched to show validation messages

    if (this.personalForm.invalid) {
      this.showErrorToast("Please fill in all required fields correctly");
      return;
    }

    this.personalForm.markAllAsTouched();
    this.updatePersonalErrorMessages();
    this.isLoading = true;

    const base64Data = this.extractBase64FromAvatar();

    const payload = {
      first_name: this.personalForm.value.first_name,
      last_name: this.personalForm.value.last_name,
      company_name: this.personalForm.value.company_name,
      contact_phone: this.personalForm.value.contact_phone,
      email_address: this.personalForm.value.email_address,
      company_site: this.personalForm.value.company_site,
      avatar: base64Data
    };

    this.api.post("user_management/save_profile", payload).subscribe({
      next: () => {
        this.updateLocalUserData();
        this.showSuccessToast("Personal information updated successfully");
        this.fetchUser(0);
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err) => {
        this.showErrorToast(err.message || "Failed to update personal info");
        this.error = err.message || "Failed to update personal info";
        this.isLoading = false;
        this.cdr.detectChanges();
      },
    });
  }

  private extractBase64FromAvatar(): string {
    if (this.user.avatar?.includes(",")) { // NOSONAR
      return this.user.avatar.split(",")[1];
    }
    return "";
  }

  private updateLocalUserData(): void {
    this.user.firstName = this.personalForm.value.first_name;
    this.user.lastName = this.personalForm.value.last_name;
    this.user.companyName = this.personalForm.value.company_name;
    this.user.phone = this.personalForm.value.contact_phone;
    this.user.email = this.personalForm.value.email_address;
    this.user.companySite = this.personalForm.value.company_site;
  }

  saveAccount() {
    if (this.accountForm.invalid) return;
    this.isLoading = true;

    const formValues = this.accountForm.value;

    const payload = Object.assign(this.user, {
      username: formValues.username,
      language: formValues.language?.id ? formValues.language.id : this.user.language,
      timeZone: formValues.timeZone?.id ? formValues.timeZone.id : this.user.timeZone,
      communication: {
        email: formValues.communicationEmail,
        sms: formValues.communicationSMS,
        phone: formValues.communicationPhone
      }
    })

    this.api.post("user_management/save", payload).subscribe({
      next: () => {
        this.showSuccessToast("Personal information updated successfully");
        this.fetchUser(1);
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err) => {
        this.showErrorToast(err.message || "Failed to update personal info");
        this.error = err.message || "Failed to update personal info";
        this.isLoading = false;
        this.cdr.detectChanges();
      }, complete: () => {
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });

  }

  savePassword() {
    this.passwordForm.markAllAsTouched();
    if (this.passwordForm.invalid) {
      this.passwordMsg = null;
      return;
    }

    const validationError = this.validatePasswordChange();
    if (validationError) {
      this.passwordMsg = validationError;
      return;
    }

    this.isLoading = true;
    this.passwordMsg = null;

    const payload = this.buildPasswordPayload();

    this.api.post("auth/update/password", payload).subscribe({
      next: (res) => {
        this.handlePasswordChangeResponse(res);
      },
      error: (err) => {
        this.handlePasswordChangeError(err);
      },
    });
    this.selectedTabIndex = 2;
  }

  private validatePasswordChange(): string | null {
    const password = this.passwordForm.value.password;
    const cPassword = this.passwordForm.value.cPassword;

    if (password !== cPassword) {
      return "Password doesn't match with confirm password.";
    }

    if (!this.isPasswordStrong) {
      return "Password strength is not sufficient. Please choose a stronger password.";
    }

    if (!this.user?.id) {
      return "User ID not found. Please refresh and try again.";
    }

    return null;
  }

  private buildPasswordPayload(): any {
    return {
      id: this.user.id,
      currentPassword: this.passwordForm.value.currentPassword,
      password: this.passwordForm.value.password,
      confirmpassword: this.passwordForm.value.cPassword,
    };
  }

  private handlePasswordChangeResponse(res: any): void {
    const response = res as any; // NOSONAR
    if (response?.status === false) {
      const errorMessage = response.msg || "Failed to change password";
      this.showErrorToast(errorMessage);
      this.isLoading = false;
      this.cdr.detectChanges();
      return;
    }

    this.showSuccessToast("Password changed successfully");
    this.passwordForm.reset();
    this.isPasswordStrong = false;
    this.isLoading = false;
    const logoutTimeout = setTimeout(() => {
      clearTimeout(logoutTimeout);
      this.authService.logout('Your password has been changed successfully. Please login with your new password.');
    }, 2000);
    this.cdr.detectChanges();
  }

  private handlePasswordChangeError(err: any): void {
    console.error("Password change error:", err);
    const errorMessage = this.extractErrorMessage(err);
    this.showErrorToast(errorMessage);
    this.isLoading = false;
    this.cdr.detectChanges();
  }

  private extractErrorMessage(err: any): string {
    if (err?.error.msg) {
      return err.error.msg;
    }
    if (err.message) {
      return err.message;
    }
    return "Failed to change password";
  }

  passwordValidator(control: AbstractControl): ValidationErrors | null {
    const passwordRegex =
      /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&#])[A-Za-z\d@$!%*?&#]{12,16}$/;
    if (!control.value) return null;
    return passwordRegex.test(control.value) ? null : { invalidPassword: true };
  }

  passwordValid(isValid: boolean): void {
    this.isPasswordStrong = isValid;
  }

  onPasswordKeydown(event: KeyboardEvent): void {
    // Prevent Ctrl+C, Ctrl+V, and Ctrl+A for password fields
    if (!event.ctrlKey) {
      return;
    }

    const key = event.key.toLowerCase();
    if (key === 'c' || key === 'v' || key === 'a') {
      event.preventDefault();
      this.showPasswordSecurityMessage(key);
    }
  }

  private showPasswordSecurityMessage(key: string): void {
    const messages: Record<string, string> = {
      'c': "Copying passwords is not allowed for security reasons",
      'v': "Pasting passwords is not allowed for security reasons",
      'a': "Selecting all password text is not allowed for security reasons"
    };
    this.showErrorToast(messages[key]);
  }

  onPasswordPaste(event: ClipboardEvent): void {
    // Prevent pasting in password fields
    event.preventDefault();
    this.showErrorToast("Pasting passwords is not allowed for security reasons");
  }

  saveEmailSettings() {
    if (this.emailSettingsForm.invalid) return;

    const formValues = this.emailSettingsForm.value;
    const payload = this.buildEmailSettingsPayload(formValues);

    // Update user's email settings locally
    this.user.emailSettings = payload.emailSettings;
    this.selectedTabIndex = 3;
  }

  private buildEmailSettingsPayload(formValues: any): any {
    return {
      emailSettings: {
        emailNotification: formValues.emailNotification,
        sendCopyToPersonalEmail: formValues.sendCopyToPersonalEmail,
        activityRelatesEmail: {
          youHaveNewNotifications: formValues.youHaveNewNotifications,
          youAreSentADirectMessage: formValues.youAreSentADirectMessage,
          someoneAddsYouAsAsAConnection: formValues.someoneAddsYouAsAsAConnection,
          uponNewOrder: formValues.uponNewOrder,
          newMembershipApproval: formValues.newMembershipApproval,
          memberRegistration: formValues.memberRegistration,
        },
        updatesFromKeenthemes: {
          newsAboutKeenthemesProductsAndFeatureUpdates:
            formValues.newsAboutKeenthemesProductsAndFeatureUpdates,
          tipsOnGettingMoreOutOfKeen: formValues.tipsOnGettingMoreOutOfKeen,
          thingsYouMissedSindeYouLastLoggedIntoKeen:
            formValues.thingsYouMissedSindeYouLastLoggedIntoKeen,
          newsAboutMetronicOnPartnerProductsAndOtherServices:
            formValues.newsAboutMetronicOnPartnerProductsAndOtherServices,
          tipsOnMetronicBusinessProducts: formValues.tipsOnMetronicBusinessProducts,
        },
      },
    };
  }

  deactivateAccount() {
    // Imitate old-profile: show confirmation, then update local user state (no backend call)
    // if (confirm("Are you sure you want to deactivate your account?")) {
    //   this.isLoading = true;

    //   // Simulate API call
    //   setTimeout(() => {
    //     if (this.user) {
    //       this.user.deactivated = true;
    //     }
    //     this.showSuccessToast("Account has been deactivated");
    //     this isLoading = false;
    //     this.cdr.detectChanges();
    //   }, 1000);
    // }
  }

  private showSuccessToast(message: string): void {
    this.displayToast(message, "success");
  }

  private showErrorToast(message: string): void {
    this.displayToast(message, "error");
  }

  private displayToast(message: string, type: "success" | "error" | "warning" | "info"): void {
    this.showToast = false; // Reset first

    // Use setTimeout to ensure proper rendering
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = type;
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }

  get initials(): string {
    const letters = [this.user?.firstName, this.user?.lastName].map((name) => name?.charAt(0) ?? "").join("");
    return letters.toUpperCase() || "U";
  }

  /** The message under a personal field: from typing first, then from the form's own checks. */
  personalError(name: string): string {
    const typed: Record<string, string> = {
      first_name: this.errorMessages.firstname,
      last_name: this.errorMessages.lastname,
      company_name: this.errorMessages.companyName,
      contact_phone: this.errorMessages.contactPhone,
    };
    return typed[name] || this.firstError(this.personalForm, name, PERSONAL_ERRORS[name]);
  }

  passwordError(name: "currentPassword" | "password" | "cPassword"): string {
    if (name === "cPassword") {
      const { password, cPassword } = this.passwordForm.value;
      return this.passwordForm.get(name)?.touched && password !== cPassword
        ? "Password and Confirm Password didn't match."
        : "";
    }
    return this.firstError(this.passwordForm, name, PASSWORD_ERRORS[name]);
  }

  private firstError(form: FormGroup, name: string, messages: Record<string, string>): string {
    const control = form.get(name);
    if (!control?.touched) return "";
    const failed = Object.keys(messages).find((key) => control.hasError(key));
    return failed ? messages[failed] : "";
  }

  allowAlphabetsOnly(
    event: KeyboardEvent,
    field: "firstname" | "lastname" | "companyName" | "contactPhone" // NOSONAR
  ): void {
    const inputElement = event.target as HTMLInputElement;
    this.clearExistingTimeout(field);

    if (field === "contactPhone") {
      this.validatePhoneInput(event, inputElement, field);
    } else {
      this.validateAlphabetInput(event, inputElement, field);
    }
  }

  private clearExistingTimeout(field: "firstname" | "lastname" | "companyName" | "contactPhone"): void {
    if (this.errorTimeouts[field]) {
      clearTimeout(this.errorTimeouts[field]);
    }
  }

  private validatePhoneInput(
    event: KeyboardEvent,
    inputElement: HTMLInputElement,
    field: "contactPhone"
  ): void {
    const numberRegex = /^[0-9]*$/; // NOSONAR

    if (!numberRegex.test(event.key)) {
      this.setFieldError(field, "Only numeric values are allowed.", event);
      return;
    }

    if (inputElement.value.length >= 10) {
      this.setFieldError(field, "Maximum 10 digits allowed.", event);
    } else {
      this.errorMessages[field] = "";
    }
  }

  private validateAlphabetInput(
    event: KeyboardEvent,
    inputElement: HTMLInputElement,
    field: "firstname" | "lastname" | "companyName"
  ): void {
    const alphabetRegex = /^[a-zA-Z]*$/;

    if (!alphabetRegex.test(event.key)) {
      const errorMessage = this.getAlphabetValidationError(event.key);
      this.setFieldError(field, errorMessage, event);
      return;
    }

    if (inputElement.value.length >= 250) {
      this.setFieldError(field, "Maximum character limit of 250 reached.", event);
    } else {
      this.errorMessages[field] = "";
    }
  }

  private getAlphabetValidationError(key: string): string {
    return !isNaN(Number(key))
      ? "Numbers are not allowed."
      : "Only alphabets are allowed.";
  }

  private setFieldError(
    field: "firstname" | "lastname" | "companyName" | "contactPhone",
    message: string,
    event: KeyboardEvent
  ): void {
    this.errorMessages[field] = message;
    this.setErrorTimeout(field);
    event.preventDefault();
  }

  private setErrorTimeout(field: "firstname" | "lastname" | "companyName" | "contactPhone"): void {
    // Set timeout to clear error message after 3 seconds
    this.errorTimeouts[field] = setTimeout(() => {
      this.errorMessages[field] = "";
      this.cdr.detectChanges();
    }, 3000);
  }

  clearFieldError(field: "firstname" | "lastname" | "companyName" | "contactPhone"): void {
    // Clear custom error message when field value changes
    if (this.errorMessages[field]) {
      this.errorMessages[field] = "";
    }
    // Also clear any pending timeout
    if (this.errorTimeouts[field]) {
      clearTimeout(this.errorTimeouts[field]);
      delete this.errorTimeouts[field];
    }
  }

  private updatePersonalErrorMessages(): void {
    if (!this.personalForm) return;

    const formFields = {
      firstname: this.personalForm.get('first_name'),
      lastname: this.personalForm.get('last_name'),
      companyName: this.personalForm.get('company_name'),
      contactPhone: this.personalForm.get('contact_phone'),
      site: this.personalForm.get('company_site')
    };

    this.errorMessages.firstname = this.getFieldErrorMessage(formFields.firstname, 'First name is required.');
    this.errorMessages.lastname = this.getFieldErrorMessage(formFields.lastname, 'Last name is required.');
    this.errorMessages.companyName = this.getCompanyNameError(formFields.companyName);
    this.errorMessages.contactPhone = this.getPhoneError(formFields.contactPhone);
    this.errorMessages.site = this.getFieldErrorMessage(formFields.site, 'Company site is required.');
  }

  private getFieldErrorMessage(control: any, requiredMessage: string): string {
    return control?.hasError('required') ? requiredMessage : '';
  }

  private getCompanyNameError(control: any): string {
    if (control?.hasError('required')) {
      return 'Company name is required.';
    }
    if (control?.hasError('minlength')) {
      return 'Company name must be at least 2 characters.';
    }
    return '';
  }

  private getPhoneError(control: any): string {
    if (control?.hasError('required')) {
      return 'Contact phone is required.';
    }
    if (control?.hasError('pattern')) {
      return 'Contact phone must be 10 digits.';
    }
    return '';
  }


}
